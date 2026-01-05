const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const authRoutes = require('./routes/auth'); 
const medecinRoutes = require('./routes/medecinRoutes'); 
const produitRoutes = require('./routes/produitRoutes');
const concurrentRoutes = require('./routes/concurrentRoutes');
const clientRoutes = require('./routes/clientRoutes');
const userRoutes = require('./routes/userRoutes');
const fournisseurRoutes = require('./routes/fournisseurRoutes');
const caRoutes = require('./routes/caRoutes');
const plansRoutes = require('./routes/plansRoutes');
const evaluationRoutes = require('./routes/evaluationRoutes');
const rapportRoutes = require('./routes/rapportRoutes');
const bonsCommandeRoutes = require('./routes/bonsCommandeRoutes');
const bonsSortieRoutes = require('./routes/bonsSortieRoutes');
const ventesRoutes = require('./routes/ventesRoutes');

require('dotenv').config();

const app = express();
const prisma = new PrismaClient();
const path = require('path');

// --- FIX BIGINT ---
// Permet à JSON.stringify de gérer les BigInt (transformés en string)
BigInt.prototype.toJSON = function () {
  return this.toString();
};


app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.set("trust proxy", 1);



// Serve media files (so DB filename -> URL: /media/uploads/rapports/<file>)
app.use('/media', express.static(path.join(__dirname, 'media')));

// Routes d'authentification
app.use('/api/auth', authRoutes); 
app.use('/api/medecins', medecinRoutes); 
app.use('/api/rapports', rapportRoutes);
app.use('/api/produits', produitRoutes);
app.use('/api/concurrents', concurrentRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/fournisseurs', fournisseurRoutes);
app.use('/api/conges-absences', caRoutes);
app.use('/api/plans', plansRoutes);
app.use('/api/users', userRoutes);
app.use('/api/evaluations', evaluationRoutes);
app.use('/api/bons-commande', bonsCommandeRoutes);
app.use('/api/bons-sortie', bonsSortieRoutes);
app.use('/api/ventes', ventesRoutes);




// Route de test (on garde l'ancienne)
app.get('/api/status', async (req, res) => {
  try {
    const userCount = await prisma.auth_user.count();
    res.json({ status: 'success', totalUsers: userCount });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
});