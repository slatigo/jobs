'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('jobs', 'status', {
      type: Sequelize.ENUM('draft', 'active', 'closed'),
      allowNull: false,
      defaultValue: 'active'
    });

    await queryInterface.changeColumn('jobs', 'deadline', {
      type: Sequelize.DATE,
      allowNull: true
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(
      "UPDATE jobs SET status = 'closed' WHERE status = 'draft'"
    );
    await queryInterface.changeColumn('jobs', 'status', {
      type: Sequelize.ENUM('active', 'closed'),
      allowNull: false,
      defaultValue: 'active'
    });
  }
};
