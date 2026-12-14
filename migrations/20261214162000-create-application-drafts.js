'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const existing = new Set(await queryInterface.showAllTables());

    if (!existing.has('application_drafts')) {
      await queryInterface.createTable('application_drafts', {
        id: {
          type: Sequelize.INTEGER.UNSIGNED,
          primaryKey: true,
          autoIncrement: true
        },
        job_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: 'jobs', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE'
        },
        user_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: 'users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE'
        },
        full_name: {
          type: Sequelize.STRING(120),
          allowNull: true
        },
        email: {
          type: Sequelize.STRING(160),
          allowNull: true
        },
        phone: {
          type: Sequelize.STRING(30),
          allowNull: true
        },
        cover_letter: {
          type: Sequelize.TEXT,
          allowNull: true
        },
        attachment_url: {
          type: Sequelize.STRING(500),
          allowNull: true
        },
        attachment_name: {
          type: Sequelize.STRING(255),
          allowNull: true
        },
        attachment_mime: {
          type: Sequelize.STRING(100),
          allowNull: true
        },
        attachment_size: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: true
        },
        created_at: {
          type: Sequelize.DATE,
          allowNull: false
        },
        updated_at: {
          type: Sequelize.DATE,
          allowNull: false
        }
      });

      await queryInterface.addIndex('application_drafts', ['job_id', 'user_id'], {
        unique: true,
        name: 'application_drafts_job_user_unique'
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('application_drafts');
  }
};
