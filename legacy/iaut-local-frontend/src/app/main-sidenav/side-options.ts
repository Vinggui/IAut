//These are the options available at the sideNav bar of the main page

export const sideNavOptions = {
  notLogged: [
    {
      text:'mainSidenav.home',
      link:'',
      icon:'house',
      tooltip:'mainSidenav.home',
      activeLink:''
    },
    // {
    //   text:'mainSidenav.login',
    //   link:'/welcome',
    //   icon:'account_box',
    //   tooltip:'mainSidenav.login',
    //   activeLink:'active-list-item'
    // },
  ],

  loggedIn: [
    {
      text:'mainSidenav.devices',
      link:'/devices',
      icon:'developer_board',
      tooltip:'mainSidenav.devices',
      activeLink:'active-list-item'
    },
    {
      text:'mainSidenav.schedules',
      link:'/schedules',
      icon:'event',
      tooltip:'mainSidenav.schedules',
      activeLink:'active-list-item'
    },
    {
      text:'mainSidenav.rules',
      link:'/rules',
      icon:'call_split',
      tooltip:'mainSidenav.rules',
      activeLink:'active-list-item'
    },
    {
      text:'mainSidenav.configuration',
      link:'/config',
      icon:'settings_applications',
      tooltip:'mainSidenav.configuration',
      activeLink:'active-list-item'
    },
    {
      text:'mainSidenav.help',
      link:'/help',
      icon:'developer_board',
      tooltip:'mainSidenav.help',
      activeLink:'active-list-item'
    }
  ],
}