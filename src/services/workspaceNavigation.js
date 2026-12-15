const websiteContent = require('./websiteContent').createWebsiteContentService();
const workspaceClients = require('./workspaceClients');
const workspaceStaffAccess = require('./workspaceStaffAccess');
const workspaceServices = require('./workspaceServices');
const workspaceReports = require('./workspaceReportsProfileView');
const workspaceClinicHours = require('./workspaceClinicHoursReadView');
const workspaceForms = require('./workspaceForms');
const giftVouchers = require('./giftVouchers').createGiftVoucherService();
const shilohRewards = require('./shilohRewards').createShilohRewardsService();
const problemReports = require('./problemReports');

const DESTINATIONS = Object.freeze({
  website: '/calendar/website',
  dashboard: '/calendar/workspace',
  recovery: '/calendar/workspace/recovery',
  calendar: '/calendar/read-only?view=week&staff=all&phoneStaff=default',
  clients: '/calendar/clients',
  clientInsights: '/calendar/clients/insights',
  messages: '/calendar/messages',
  staff: '/calendar/team/staff-access',
  services: '/calendar/services',
  forms: '/calendar/forms',
  reports: '/calendar/reports',
  clinicHours: '/calendar/clinic-hours',
  clinicCheckin: '/calendar/check-in/devices',
  vouchers: '/calendar/vouchers',
  rewards: '/calendar/rewards',
  problemReports: '/calendar/problem-reports',
});

function allowedDestination(allowed, key) {
  return allowed ? { allowed: true, href: DESTINATIONS[key] } : { allowed: false, href: null };
}

function resolveStaffAccess(service, adminId) {
  const resolver = typeof service?.resolveManageAccess === 'function'
    ? service.resolveManageAccess
    : service?.resolveAccess;
  if (typeof resolver !== 'function') return Promise.resolve(null);
  return resolver.call(service, adminId);
}

function staffDestinationFor(service) {
  return typeof service?.resolveManageAccess === 'function'
    ? DESTINATIONS.staff
    : '/calendar/team';
}

function createWorkspaceNavigationService({
  env = process.env,
  checkinAccessService = require('./clinicIpadCheckin').createClinicIpadCheckinService(),
  websiteAccessService = { resolveAccess:async () => null },
  clientAccessService = workspaceClients,
  staffAccessService = workspaceStaffAccess,
  servicesAccessService = workspaceServices,
  formsAccessService = workspaceForms,
  reportsAccessService = workspaceReports,
  clinicHoursAccessService = workspaceClinicHours,
  voucherAccessService = giftVouchers,
  rewardsAccessService = shilohRewards,
  recoveryAccess = null,
  problemReportsAccessService = { resolveWorkspaceAccess: async () => null },
} = {}) {
  async function resolve({ session } = {}) {
    const adminId = session?.adminId;
    const calendarAllowed = Boolean(session?.viewer);
    const [clients, staff, services, forms, reports, clinicHours, vouchers, rewards, problemReportAccess, website, checkin] = await Promise.allSettled([
      clientAccessService.resolveAccess(adminId),
      resolveStaffAccess(staffAccessService, adminId),
      servicesAccessService.resolveAccess(adminId),
      formsAccessService.resolveAccess(adminId),
      reportsAccessService.resolveAccess(adminId),
      clinicHoursAccessService.resolveAccess(adminId),
      voucherAccessService.resolveAccess(adminId),
      rewardsAccessService.resolveAccess(adminId),
      problemReportsAccessService.resolveWorkspaceAccess(adminId),
      websiteAccessService.resolveAccess(adminId),
      String(env.SHILOH_CLINIC_IPAD_CHECKIN_ENABLED).toLowerCase() === 'true' ? checkinAccessService.canActivate(adminId) : Promise.resolve(null),
    ]);
    const clientsAllowed = clients.status === 'fulfilled' && Boolean(clients.value);
    const clientToolsAllowed = [forms, vouchers, rewards].some(result => result.status === 'fulfilled' && Boolean(result.value));
    const staffAllowed = staff.status === 'fulfilled' && Boolean(staff.value);
    return {
      website: allowedDestination(website.status === 'fulfilled' && Boolean(website.value), 'website'),
      dashboard: allowedDestination(calendarAllowed, 'dashboard'),
      calendar: allowedDestination(calendarAllowed, 'calendar'),
      ...(recoveryAccess && await recoveryAccess(session).catch(()=>false)
        ? {recovery:allowedDestination(true,'recovery')} : {}),
      clients: allowedDestination(clientsAllowed || clientToolsAllowed, 'clients'),
      clientInsights: allowedDestination(clientsAllowed, 'clientInsights'),
      messages: allowedDestination(clientsAllowed, 'messages'),
      staff: staffAllowed ? { allowed: true, href: staffDestinationFor(staffAccessService) } : { allowed: false, href: null },
      services: allowedDestination(services.status === 'fulfilled' && Boolean(services.value), 'services'),
      forms: allowedDestination(forms.status === 'fulfilled' && Boolean(forms.value), 'forms'),
      reports: allowedDestination(reports.status === 'fulfilled' && Boolean(reports.value), 'reports'),
      clinicCheckin: allowedDestination(checkin.status === 'fulfilled' && checkin.value?.clientScope?.kind === 'clinic', 'clinicCheckin'),
      clinicHours: allowedDestination(clinicHours.status === 'fulfilled' && Boolean(clinicHours.value), 'clinicHours'),
      vouchers: allowedDestination(vouchers.status === 'fulfilled' && Boolean(vouchers.value), 'vouchers'),
      rewards: allowedDestination(rewards.status === 'fulfilled' && Boolean(rewards.value), 'rewards'),
      problemReports: problemReportAccess.status === 'fulfilled' && problemReportAccess.value?.canSubmit === true
        ? {
          allowed: true,
          href: DESTINATIONS.problemReports,
          badge: problemReportAccess.value.canManage === true ? Number(problemReportAccess.value.openCount || 0) : 0,
        }
        : { allowed: false, href: null },
    };
  }

  return { resolve };
}

const service = createWorkspaceNavigationService({ recoveryAccess:require('./workspaceRecovery').accessible, problemReportsAccessService: problemReports, websiteAccessService:websiteContent });

module.exports = {
  DESTINATIONS,
  allowedDestination,
  resolveStaffAccess,
  staffDestinationFor,
  createWorkspaceNavigationService,
  ...service,
};
