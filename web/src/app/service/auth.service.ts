import { Injectable } from '@angular/core';
import { Router } from '@angular/router';

import PouchDB from 'pouchdb';
import PouchAuth from 'pouchdb-authentication';
PouchDB.plugin(PouchAuth);

import { Observable, of, defer, from, ReplaySubject } from 'rxjs';
import { switchMap, catchError } from 'rxjs/operators';
import { User } from '../db-models/user.model';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  user$: Observable<User>;

  private lUsersDB: PouchDB.Database;
  private userSubject: ReplaySubject<User>;

  constructor(
    private router: Router
  ) {
    // this.lUsersDB = new PouchDB('http://10.0.0.42:5984/_users', {
    //   fetch(url, opts) {
    //     opts.credentials = 'include';
    //     return PouchDB.fetch(url, opts);
    //   },
    //   skip_setup: true
    // });
    this.lUsersDB = new PouchDB('http://192.168.1.84:5984/_users', { skip_setup: true });

    this.recoverSession();

    this.userSubject = new ReplaySubject();

    this.user$ = this.userSubject.asObservable();
  }

  private recoverSession() {
    const recoveredSession = defer(() => from(this.lUsersDB.getSession())).pipe(
      switchMap(response => {
        console.log(response);
        if (response.ok) {
          if (!response.userCtx.name) {
            return of(null);
          } else {
            return this.retrieveUserData(response.userCtx.name);
          }
        }
      }),
      catchError(error => {
        console.log('Recovering sessions');
        console.log(error);
        return of(null);
      })
    );
    recoveredSession.subscribe(
      (user) => { this.userSubject.next(user); },
      (err) => { console.log(err); },
      () => { }
    );
  }

  private retrieveUserData(uid: string): Observable<User> {
    return from(this.lUsersDB.getUser(uid)).pipe(
      switchMap(response => {
        if (response) {
          const doc: User = {
            uid: response._id,
            email: (response as any).email,
            displayName: (response as any).displayName,
            birthday: (response as any).birthday,
            roles: response.roles,
          };
          console.log(doc);
          return of(doc);
        }
        return of(null);
      }),
      catchError(error => {
        console.log('Recovering user data');
        console.log(error);
        return of(null);
      })
    );
  }

  async isFirstAccess() {
    try {
      const resp = await this.lUsersDB.info();
      if (resp['error']) {
        return false;
      }
      return true;
    } catch (err) {
      console.log('Trying to verify for the first access');
      console.log(err);
      return false;
    }
  }

  async signUp(userData: User, pwd: string) {
    try {
      const ans = await this.lUsersDB.signUp(userData.email, pwd, {
        metadata: {
          displayName: userData.displayName,
          birthday: userData.birthday
        }
      });
      return true;
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async signIn(email: string, pwd: string) {
    try {
      const ans = await this.lUsersDB.logIn(email, pwd);
      console.log(ans);
      this.recoverSession();
      return true;
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async signOut() {
    try {
      const ans = await this.lUsersDB.logOut();
      this.userSubject.next(null);
    } catch (err) {
      console.log(err);
      return null;
    }
    return this.router.navigate(['/welcome']);
  }

  async updateUserData(user: User) {
    const db = new PouchDB('http://10.0.0.42:5984/user_commands');

    const device = {
      identification: 'a@a',
      registry: {
        createdAt: '2020-08-05T16:43:34.556600549-07:00',
        createdBy: 'deu certo',
      },
      commandType: 'device_input',

      deviceInput: {
        driverID: 'PMbNixmFx87HsVHS6iAz',
        deviceAddress: 'asdasd',
        deviceCode: 'sensor',
        inputCode: 'in3',
        value: 'begin',
      },
    };

    const resp = await db.post(device);
    // const userRef: AngularFirestoreDocument<User> = this.afs.doc(`users/${uid}`);

    // const data = {
    //   uid,
    //   email,
    //   displayName,
    //   photoURL
    // };

    // return userRef.set(data, { merge: true });
    return true;
  }
}
