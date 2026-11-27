import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { ENV, type AppEnv } from '../common/env';
import { AdminAuthController } from './admin-auth.controller';
import { AdminAuthService } from './admin-auth.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { TelegramAuthService } from './telegram.service';
import { WebLoginService } from './web-login.service';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ENV],
      useFactory: (env: AppEnv) => ({
        secret: env.JWT_SECRET,
        signOptions: { expiresIn: env.JWT_DRIVER_TTL },
      }),
    }),
  ],
  controllers: [AuthController, AdminAuthController],
  providers: [AuthService, AdminAuthService, TelegramAuthService, WebLoginService],
  exports: [AuthService, AdminAuthService, TelegramAuthService, JwtModule],
})
export class AuthModule {}
