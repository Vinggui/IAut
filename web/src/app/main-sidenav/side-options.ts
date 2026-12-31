// Entries of the main side navigation.

export interface SideOption {
  text: string;
  link: string;
  icon: string;
  tooltip: string;
  activeLink: string;
  adminOnly?: boolean;
}

export const sideNavOptions: { notLogged: SideOption[]; loggedIn: SideOption[] } = {
  notLogged: [
    { text: 'mainSidenav.login', link: '/login', icon: 'login', tooltip: 'mainSidenav.login', activeLink: 'active-list-item' },
  ],

  loggedIn: [
    { text: 'mainSidenav.devices', link: '/devices', icon: 'toggle_on', tooltip: 'mainSidenav.devices', activeLink: 'active-list-item' },
    { text: 'mainSidenav.zones', link: '/zones', icon: 'meeting_room', tooltip: 'mainSidenav.zones', activeLink: 'active-list-item' },
    { text: 'services.title', link: '/services', icon: 'extension', tooltip: 'services.title', activeLink: 'active-list-item' },
    { text: 'mainSidenav.drivers', link: '/drivers', icon: 'developer_board', tooltip: 'mainSidenav.drivers', activeLink: 'active-list-item' },
    { text: 'mainSidenav.rules', link: '/rules', icon: 'account_tree', tooltip: 'mainSidenav.rules', activeLink: 'active-list-item', adminOnly: true },
    { text: 'mainSidenav.ai', link: '/ai', icon: 'smart_toy', tooltip: 'mainSidenav.ai', activeLink: 'active-list-item', adminOnly: true },
    { text: 'mainSidenav.remote', link: '/remote', icon: 'public', tooltip: 'mainSidenav.remote', activeLink: 'active-list-item' },
    { text: 'mainSidenav.account', link: '/account', icon: 'account_circle', tooltip: 'mainSidenav.account', activeLink: 'active-list-item' },
    { text: 'mainSidenav.users', link: '/users', icon: 'group', tooltip: 'mainSidenav.users', activeLink: 'active-list-item', adminOnly: true },
  ]
};
