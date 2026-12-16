const MUBS_STAFF_DOMAIN = '@mubs.ac.ug';

function isMubsStaffEmail(email) {
  return String(email || '').trim().toLowerCase().endsWith(MUBS_STAFF_DOMAIN);
}

function isInternalJob(job) {
  return Boolean(job && job.visibility === 'internal');
}

module.exports = {
  MUBS_STAFF_DOMAIN,
  isMubsStaffEmail,
  isInternalJob
};
