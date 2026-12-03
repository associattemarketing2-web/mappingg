// Channel partners' "Know more" clicks on the live map (2 Dec 2026).
//
// A signed-in channel partner (role 'agent') opening a project's details is not a sales
// lead, so app/api/my/enquire records it in the `leads` table with this source and the
// super admin sees it under S-admin → Map & Projects → Channel partners
// (app/api/admin/cp-enquiries) — never in Leads / the CRM. A partner's site-visit
// booking is still a normal lead.

export const CP_SOURCE = 'Channel partner — Know more';
