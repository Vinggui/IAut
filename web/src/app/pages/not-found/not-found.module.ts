import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NotFoundRoutingModule } from './not-found-routing.module';
import { NotFoundComponent } from './not-found.component';
import { TranslateModule } from '@ngx-translate/core';
import { FlexLayoutModule } from '@angular/flex-layout';

import {
  MatIconModule,
  MatButtonModule
} from '@angular/material';

@NgModule({
  declarations: [NotFoundComponent],
  imports: [
    CommonModule,
    NotFoundRoutingModule,
    TranslateModule,
    FlexLayoutModule,


    MatIconModule,
    MatButtonModule
  ]
})
export class NotFoundModule { }
