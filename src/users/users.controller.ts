import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common'
import { createUserSchema, updateUserSchema } from '../shared'
import type { CreateUserInput, SessionUser, TeamMember, UpdateUserInput } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { UsersService } from './users.service'

@Controller('users')
@Auth('team.manage')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(): Promise<{ items: TeamMember[] }> {
    return this.users.list()
  }

  @Post()
  @HttpCode(201)
  create(@Body(new ZodPipe(createUserSchema)) body: CreateUserInput, @CurrentUser() actor: SessionUser): Promise<TeamMember> {
    return this.users.create(body, actor)
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(updateUserSchema)) body: UpdateUserInput,
    @CurrentUser() actor: SessionUser,
  ): Promise<TeamMember> {
    return this.users.update(id, body, actor)
  }
}
