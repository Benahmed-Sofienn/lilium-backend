// backend/controllers/authController.js
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const prisma = new PrismaClient();
const SECRET_KEY = process.env.JWT_SECRET;



// LOGIQUE DE CONNEXION
// UPDATED LOGIN LOGIC
exports.login = async (req, res) => {
  const { username, password, rememberMe } = req.body;

  try {
    // 1. First find the user to check credentials
    const user = await prisma.auth_user.findUnique({
      where: { username }
    });

    if (!user) {
      return res.status(401).json({ message: "Identifiants invalides." });

    }

    if (!user.is_staff && !user.is_superuser) {
  return res.status(403).json({ message: "Accès refusé." });
}


    const isValid = await bcrypt.compare(password, user.password);

    if (!isValid) {
      return res.status(401).json({ message: "Identifiants invalides." });

    }

    // 2. Credentials are good. Now fetch the Permissions.
    // We fetch the user again (or you could do this in the first query) to get relations.
    // We need: Direct Permissions AND Group Permissions
    const userWithPermissions = await prisma.auth_user.findUnique({
      where: { id: user.id },
      include: {
        // A. Direct user permissions
        auth_user_user_permissions: {
          include: {
            auth_permission: true 
          }
        },
        // B. Group permissions
        auth_user_groups: {
          include: {
            auth_group: {
              include: {
                auth_group_permissions: {
                  include: {
                    auth_permission: true
                  }
                }
              }
            }
          }
        }
      }
    });

    // 3. Extract and Flatten Permissions into a unique Set
    const permissionSet = new Set();

    // Add Direct Permissions
    userWithPermissions.auth_user_user_permissions.forEach(up => {
      if (up.auth_permission && up.auth_permission.codename) {
        permissionSet.add(up.auth_permission.codename);
      }
    });

    // Add Group Permissions
    userWithPermissions.auth_user_groups.forEach(ug => {
      if (ug.auth_group && ug.auth_group.auth_group_permissions) {
        ug.auth_group.auth_group_permissions.forEach(gp => {
          if (gp.auth_permission && gp.auth_permission.codename) {
            permissionSet.add(gp.auth_permission.codename);
          }
        });
      }
    });

    const finalPermissions = Array.from(permissionSet);

    // 4. Generate Token
    const expiresIn = rememberMe ? '30d' : '24h';
const token = jwt.sign(
  { sub: String(user.id), username: user.username, is_superuser: user.is_superuser },
  SECRET_KEY,
  { expiresIn, issuer: 'lilium-api' }
);


    // 5. Send Response
    res.json({ 
      expiresIn,
      token, 
      user: { 
        id: user.id, 
        username: user.username,
        is_superuser: user.is_superuser,
      } 
    });

  } catch (error) {
    console.error("Erreur Login:", error);
    res.status(500).json({ message: "Erreur serveur." });
  }
};

exports.me = async (req, res) => {
  try {
    const userId = req.user.id;

    const user = await prisma.auth_user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        first_name: true,
        last_name: true,
        email: true,
        is_superuser: true,
        is_staff: true,
        is_active: true,
      },
    });

    if (!user) return res.status(401).json({ message: "Utilisateur introuvable." });
    if (!user.is_active) return res.status(403).json({ message: "Compte désactivé." });

    const profile = await prisma.accounts_userprofile.findUnique({
      where: { user_id: userId },
      select: {
        id: true,
        rolee: true, // DB name
        region: true,
        work_as_commercial: true,
        hidden: true,
      },
    });

    const role = profile?.rolee ?? null;

    // Add role into user (API name = role)
    return res.json({
      user: { ...user, role },   // <-- mobile reads user.role
      profile,
    });
  } catch (e) {
    console.error("Erreur /me:", e);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};


exports.scopeUsers = async (req, res) => {
  try {
    const selfId = req.user.id;

    // Always include self
    const self = await prisma.auth_user.findUnique({
      where: { id: selfId },
      select: { id: true, username: true, first_name: true, last_name: true, is_active: true },
    });

    if (!self) return res.status(401).json({ message: "Utilisateur introuvable." });

    let underUsers = [];

    // As per your stated rule: only superuser gets under-users
    if (req.user.is_superuser) {
      const profile = await prisma.accounts_userprofile.findUnique({
        where: { user_id: selfId },
        select: { id: true },
      });

      if (profile?.id) {
        const rows = await prisma.accounts_userprofile_usersunder.findMany({
          where: { userprofile_id: profile.id },
          select: {
            auth_user: {
              select: { id: true, username: true, first_name: true, last_name: true, is_active: true },
            },
          },
        });

        underUsers = rows.map((r) => r.auth_user).filter(Boolean);
      }
    }

    // Deduplicate + keep self first
    const map = new Map();
    [self, ...underUsers].forEach((u) => map.set(u.id, u));

    const scopeUsers = Array.from(map.values());
    const scopeUserIds = scopeUsers.map((u) => u.id);

    return res.json({ scopeUsers, scopeUserIds });
  } catch (e) {
    console.error("Erreur /scope-users:", e);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};



