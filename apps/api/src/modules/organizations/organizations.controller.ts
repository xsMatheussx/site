import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ListQueryDto } from '../../common/pagination';
import { OrganizationsService } from './organizations.service';
import {
  AcceptInvitationDto,
  CreateOrganizationDto,
  InviteMemberDto,
  UpdateMemberRoleDto,
  UpdateOrganizationDto,
} from './dto/organization.dto';

@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Post()
  create(@Req() req: any, @Body() dto: CreateOrganizationDto) {
    return this.organizations.create(req.user.id, dto);
  }

  @Get()
  listMine(@Req() req: any, @Query() query: ListQueryDto) {
    return this.organizations.listMine(req.user.id, query);
  }

  // Antes de :id para não colidir com a rota da organização.
  @Post('invitations/accept')
  acceptInvitation(@Req() req: any, @Body() dto: AcceptInvitationDto) {
    return this.organizations.acceptInvitation(req.user.id, dto.token);
  }

  @Get(':id')
  get(@Req() req: any, @Param('id') id: string) {
    return this.organizations.get(req.user.id, id, req.user.roles);
  }

  @Patch(':id')
  update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateOrganizationDto) {
    return this.organizations.update(req.user.id, id, dto);
  }

  @Get(':id/members')
  listMembers(@Req() req: any, @Param('id') id: string, @Query() query: ListQueryDto) {
    return this.organizations.listMembers(req.user.id, id, query);
  }

  @Patch(':id/members/:userId')
  updateMemberRole(
    @Req() req: any,
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.organizations.updateMemberRole(req.user.id, id, userId, dto.role);
  }

  @Delete(':id/members/:userId')
  removeMember(@Req() req: any, @Param('id') id: string, @Param('userId') userId: string) {
    return this.organizations.removeMember(req.user.id, id, userId);
  }

  @Post(':id/invitations')
  invite(@Req() req: any, @Param('id') id: string, @Body() dto: InviteMemberDto) {
    return this.organizations.invite(req.user.id, id, dto);
  }

  @Get(':id/invitations')
  listInvitations(@Req() req: any, @Param('id') id: string, @Query() query: ListQueryDto) {
    return this.organizations.listInvitations(req.user.id, id, query);
  }

  @Delete(':id/invitations/:invitationId')
  revokeInvitation(
    @Req() req: any,
    @Param('id') id: string,
    @Param('invitationId') invitationId: string,
  ) {
    return this.organizations.revokeInvitation(req.user.id, id, invitationId);
  }
}
