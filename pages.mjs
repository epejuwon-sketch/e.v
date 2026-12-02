// PAGES - the 112-page information architecture, reconciled honestly.
//
// The approved structure is:
//   pages 01-90   core ULTRON systems and departments
//   pages 91-96   ORBIT and device pages
//   pages 97-111  settings and configuration
//   page  112     ULTRON Master Terminal
//
// What this file does NOT do is invent 112 page names. The brief supplied so
// far gives the ranges and the final page, not the individual identities, so
// every slot below is recorded with status "unassigned" until its approved
// name is supplied. Page 112 is the one identity confirmed by both the brief
// and the existing interface, and it is genuinely live.
//
// The eight application screens that already exist are listed separately as
// `screens`. They are real and working; they simply have no approved page
// number yet, and pretending they do would be a lie.

export const PAGE_GROUPS = {
  core: 'Core systems',
  orbit: 'ORBIT and devices',
  settings: 'Settings',
  master: 'Master Terminal',
};

export const PAGE_STATUSES = ['live', 'partial', 'planned', 'blocked', 'unassigned'];

// The screens that exist in public/app.js today. `page` stays null where the
// approved page number is not known.
const SCREENS = [
  { id: 'terminal', title: 'Master Terminal', route: '#/terminal', page: 112 },
  { id: 'chat', title: 'E.V. conversation', route: '#/chat', page: null },
  { id: 'tasks', title: 'Tasks', route: '#/tasks', page: null },
  { id: 'agents', title: 'Agents', route: '#/agents', page: null },
  { id: 'connections', title: 'Connections', route: '#/connections', page: null },
  { id: 'memory', title: 'Memory', route: '#/memory', page: null },
  { id: 'status', title: 'Status', route: '#/status', page: null },
  { id: 'audit', title: 'Audit', route: '#/audit', page: null },
];

function groupFor(page) {
  if (page === 112) return 'master';
  if (page >= 97) return 'settings';
  if (page >= 91) return 'orbit';
  return 'core';
}

// The full register, built from the approved ranges. Only confirmed identities
// carry a name.
const PAGES = Array.from({ length: 112 }, (_, index) => {
  const page = index + 1;
  const group = groupFor(page);
  if (page === 112) {
    return {
      page,
      group,
      name: 'Master Terminal',
      status: 'live',
      route: '#/terminal',
      evidence: 'public/index.html + public/app.js render the terminal screen; verified in browser.',
    };
  }
  return {
    page,
    group,
    name: null,
    status: 'unassigned',
    route: null,
    evidence: null,
  };
});

export function listPages() {
  return PAGES.map((entry) => ({ ...entry, groupLabel: PAGE_GROUPS[entry.group] }));
}

export function listScreens() {
  return SCREENS.map((screen) => ({ ...screen }));
}

export function pageSummary() {
  const byStatus = PAGES.reduce((acc, entry) => {
    acc[entry.status] = (acc[entry.status] || 0) + 1;
    return acc;
  }, {});
  const byGroup = {};
  for (const entry of PAGES) {
    byGroup[entry.group] = byGroup[entry.group] || { total: 0, identified: 0 };
    byGroup[entry.group].total += 1;
    if (entry.name) byGroup[entry.group].identified += 1;
  }
  return {
    total: PAGES.length,
    byStatus,
    byGroup,
    grouped: Object.entries(byGroup).map(([key, value]) => ({ group: key, label: PAGE_GROUPS[key], ...value })),
    screensLive: SCREENS.length,
    screensWithPageNumber: SCREENS.filter((screen) => screen.page).length,
    note: 'Only page 112 is confirmed by the approved structure. Pages 01-111 are held as unassigned slots rather than invented pages.',
  };
}
