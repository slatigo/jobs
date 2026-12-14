const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const ApplicationDraft = sequelize.define('ApplicationDraft', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  jobId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  userId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  fullName: { type: DataTypes.STRING(120), allowNull: true },
  email: { type: DataTypes.STRING(160), allowNull: true },
  phone: { type: DataTypes.STRING(30), allowNull: true },
  coverLetter: { type: DataTypes.TEXT, allowNull: true },

  // Optional saved attachment (CV / resume)
  attachmentUrl:  { type: DataTypes.STRING(500), allowNull: true },
  attachmentName: { type: DataTypes.STRING(255), allowNull: true },
  attachmentMime: { type: DataTypes.STRING(100), allowNull: true },
  attachmentSize: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }
}, {
  tableName: 'application_drafts',
  indexes: [
    { unique: true, fields: ['job_id', 'user_id'] }
  ]
});

module.exports = ApplicationDraft;
