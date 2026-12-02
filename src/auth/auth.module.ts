import { Module } from '@nestjs/common'
import { JwtModule } from '@nestjs/jwt'
import { config } from '../config'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { JwtGuard } from './jwt.guard'
import { RolesGuard } from './roles.guard'

@Module({
  imports: [JwtModule.register({ secret: config.JWT_SECRET, signOptions: { algorithm: 'HS256' } })],
  controllers: [AuthController],
  providers: [AuthService, JwtGuard, RolesGuard],
  exports: [AuthService, JwtGuard, RolesGuard, JwtModule],
})
export class AuthModule {}
