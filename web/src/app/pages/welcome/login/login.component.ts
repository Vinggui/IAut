import { Component, ChangeDetectionStrategy } from '@angular/core';
import {
  UntypedFormGroup,
  UntypedFormControl,
  Validators,
  ValidatorFn,
  ValidationErrors
} from '@angular/forms';

import { AuthService } from '../../../service/auth.service';
import { Router } from '@angular/router';
import { User } from '../../../db-models/user.model';

@Component({
    selector: 'app-login',
    templateUrl: './login.component.html',
    styleUrls: ['./login.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class LoginComponent {
  hidePwd = true;
  loading = false;
  loginInvalid = false;
  isFirstAccess = false;
  loginForm: UntypedFormGroup;
  registerForm: UntypedFormGroup;

  constructor(
    public auth: AuthService,
    private router: Router
  ) {
    this.loginForm = new UntypedFormGroup({
      email: new UntypedFormControl('', [Validators.required, Validators.email]),
      password: new UntypedFormControl('', [Validators.required, Validators.minLength(6)])
    });

    this.registerForm = new UntypedFormGroup({
      email: new UntypedFormControl('', [Validators.required, Validators.email]),
      password: new UntypedFormControl('', [Validators.required, Validators.minLength(6)]),
      confirmPass: new UntypedFormControl(''),
      fullName: new UntypedFormControl('', [Validators.required, Validators.minLength(2)]),
      birthday: new UntypedFormControl('', [Validators.required])
    }, { validators: this.mustMatchValidator });

    auth.isFirstAccess().then(
      ans => {
        this.isFirstAccess = ans;
      }
    );
  }

  private mustMatchValidator: ValidatorFn = (control: UntypedFormGroup): ValidationErrors | null => {
    const fisrtCtrl = control.get('password');
    const matchCtrl = control.get('confirmPass');

    return fisrtCtrl.value !== matchCtrl.value ? { 'passwordMissmatch': true } : null;
  }

  async doLogin() {
    this.loading = true;
    const resp = await this.auth.signIn(this.loginForm.value.email, this.loginForm.value.password);
    if (!resp) {
      this.loginInvalid = true;
    } else {
      // this.router.navigate(['/role']);
    }
    this.loading = false;
  }

  async doSignUp() {
    this.loading = true;
    const userData: User = {
      email: this.registerForm.value.email,
      displayName: this.registerForm.value.fullName,
      birthday: this.registerForm.value.birthday,
      roles: []
    };

    const resp = await this.auth.signUp(userData, this.registerForm.value.password);
    if (!resp) {
      console.log(resp);
    } else {
      this.isFirstAccess = false;
      // this.router.navigate(['/role']);
    }
    this.loading = false;
  }

  async testSignUp() {
    const userData: User = {
      email: 'bull@msn.com',
      displayName: 'Deu Certo',
      birthday: 'whatever',
      roles: []
    };

    const resp = await this.auth.updateUserData(userData);
    if (!resp) {
      console.log(resp);
    } else {
      // this.router.navigate(['/role']);
    }
  }

  keyDownFunction(event) {
    if (event.keyCode === 13 && this.loginForm.valid) {
      this.doLogin();
    }
    this.loginInvalid = false;
  }

}
