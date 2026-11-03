// This file can be replaced during build by using the `fileReplacements` array.
// `ng build --prod` replaces `environment.ts` with `environment.prod.ts`.
// The list of file replacements can be found in `angular.json`.

export const environment = {
  production: false,
  firebase: {
    apiKey: "AIzaSyCH3i-vK1ct1bjacPXVjlseZwQnfpAd_ks",
    authDomain: "iaut-ae0c6.firebaseapp.com",
    databaseURL: "https://iaut-ae0c6.firebaseio.com",
    projectId: "iaut-ae0c6",
    storageBucket: "iaut-ae0c6.appspot.com",
    messagingSenderId: "378495385762",
    appId: "1:378495385762:web:69dac1c523708ec642d7fb"
  },
  
  languages: [
    { code: "en", name: "USA"},
    { code: "pt", name: "Brasil"}
  ]
};

/*
 * For easier debugging in development mode, you can import the following file
 * to ignore zone related error stack frames such as `zone.run`, `zoneDelegate.invokeTask`.
 *
 * This import should be commented out in production mode because it will have a negative impact
 * on performance if an error is thrown.
 */
// import 'zone.js/dist/zone-error';  // Included with Angular CLI.
