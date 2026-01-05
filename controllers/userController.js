const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// Helper: Determine which User IDs the requester can access
async function getAccessibleUserIds(user) {
  // 1. Admin: Access everything
  if (user.is_superuser) return null;

  // 2. Find requester's profile
  const profile = await prisma.accounts_userprofile.findUnique({
    where: { user_id: user.id },
    select: { id: true },
  });

  // If no profile, can only see self
  if (!profile) return [user.id];

  // 3. Staff: Access self + underusers
  const dbUser = await prisma.auth_user.findUnique({
    where: { id: user.id },
    select: { is_staff: true },
  });

  if (!dbUser?.is_staff) return [user.id];

  // Fetch underusers
  const underUsers = await prisma.accounts_userprofile_usersunder.findMany({
    where: { userprofile_id: profile.id },
    select: { user_id: true },
  });

  // Return Self ID + UnderUser IDs
  return [user.id, ...underUsers.map((u) => u.user_id)];
}

async function getUsersList(req, res) {
  try {
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 100);
    const q = (req.query.q || "").trim();

    const allowedIds = await getAccessibleUserIds(req.user);

    const where = {
      ...(allowedIds ? { id: { in: allowedIds } } : {}),
      ...(q
        ? {
            OR: [
              { username: { contains: q, mode: "insensitive" } },
              { email: { contains: q, mode: "insensitive" } },
              { first_name: { contains: q, mode: "insensitive" } },
              { last_name: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    // Optimization: Select only what is needed for the List View table
    const [users, total] = await Promise.all([
      prisma.auth_user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { username: "asc" },
        select: {
          id: true,
          username: true,
          email: true,
          first_name: true,
          last_name: true,
          is_active: true,
          is_staff: true,
          is_superuser: true,
          accounts_userprofile: {
            select: {
              rolee: true,
              job_name: true,
              region: true,
              company: true,     // Added based on screenshot (Employee of)
              telephone: true,   // Added for quick contact info
              situation: true,   // Added (e.g., Maried/Single)
            },
          },
        },
      }),
      prisma.auth_user.count({ where }),
    ]);

    return res.json({ data: users, page, limit, total });
  } catch (err) {
    console.error("Erreur getUsersList:", err);
    return res.status(500).json({ error: "Failed to load users" });
  }
}

async function getUserDetail(req, res) {
  try {
    const userId = Number(req.params.id);
    if (!Number.isFinite(userId)) {
      return res.status(400).json({ error: "Invalid user id" });
    }

    // 1. Security Check
    const allowedIds = await getAccessibleUserIds(req.user);
    if (allowedIds && !allowedIds.includes(userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    // 2. Fetch Full Data
    const user = await prisma.auth_user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        email: true,
        first_name: true,
        last_name: true,
        is_active: true,
        is_staff: true,
        is_superuser: true,
        date_joined: true,
        accounts_userprofile: {
          // Select all fields visible in your screenshot
          select: {
            id: true,
            telephone: true,
            adresse: true,
            commune_id: true,
            activate: true,
            rolee: true,
            speciality_rolee: true,
            company: true,
            family: true,
            gender: true,
            region: true,
            
            // Booleans / Checkboxes
            can_send_receive_tasks: true,
            can_add_medecin: true,
            can_update_medecin: true,
            can_add_client: true,
            can_view_visites: true,
            recive_mail: true,
            hidden: true,
            work_as_commercial: true,
            is_human: true,

            // Tokens
            notification_token: true,
            ios_notification_token: true,

            // Employment / Financial
            CNAS: true,
            entry_date: true,
            conge: true,
            bank_account: true,
            bank_name: true,
            pc_paie_id: true,
            situation: true,
            job_name: true,
            code_section: true,
            code_contrat: true,
            salary: true,
            date_of_birth: true,
            contract: true, // The string field for the contract filename/path

            // Relations
            // Note: If regions_commune fails, ensure the model is in schema.prisma
            regions_commune: true, 
            accounts_userprofile_sectors: true,
            accounts_userprofile_usersunder: {
              select: {
                 // Fetching details of the under-users
                 auth_user: {
                    select: { id: true, username: true } 
                 }
              }
            }
          }
        },
      },
    });

    if (!user) return res.status(404).json({ error: "User not found" });

    return res.json(user);
  } catch (err) {
    console.error("Erreur getUserDetail:", err);
    return res.status(500).json({ error: "Failed to load user" });
  }
}

module.exports = {
  getUsersList,
  getUserDetail,
};