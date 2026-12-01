import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
  StreamableFile,
} from '@nestjs/common';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as Actor } from '../users/users.types';
import { MembersService } from './members.service';
import { MemberOrgoService } from './orgo.service';
import { AdmissionsService } from './admissions.service';

@Controller('members')
@UseGuards(AuthGuard)
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly orgo: MemberOrgoService,
    private readonly admissions: AdmissionsService,
  ) {}
  @Get('local-access')
  @Header('Cache-Control', 'private, no-store')
  localAccess(@CurrentUser() u: Actor) {
    return this.orgo.localAccessList(u);
  }
  @Post('local-access/preview') localAccessPreview(
    @CurrentUser() u: Actor,
    @Body() b: unknown,
  ) {
    return this.orgo.previewLocalAccess(u, b);
  }
  @Post('local-access/grant') localAccessGrant(
    @CurrentUser() u: Actor,
    @Body() b: unknown,
  ) {
    return this.orgo.grantLocalAccess(u, b);
  }
  @Post('local-access/:id/revoke') localAccessRevoke(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orgo.revokeLocalAccess(u, id);
  }
  @Get() @Header('Cache-Control', 'private, no-store') list(
    @CurrentUser() u: Actor,
  ) {
    return this.members.dashboard(u);
  }
  @Get('council') @Header('Cache-Control', 'private, no-store') council(
    @CurrentUser() u: Actor,
  ) {
    return this.members.council(u);
  }
  @Get('orgo') @Header('Cache-Control', 'private, no-store') orgoStatus(
    @CurrentUser() u: Actor,
  ) {
    return this.orgo.discover(u);
  }
  @Post('bulk') bulk(@CurrentUser() u: Actor, @Body() b: unknown) {
    return this.members.bulk(u, b);
  }
  @Post('orgo/bootstrap') bootstrap(@CurrentUser() u: Actor) {
    return this.orgo.bootstrap(u);
  }
  @Get('orgo/outbox') @Header('Cache-Control', 'private, no-store') outbox(
    @CurrentUser() u: Actor,
  ) {
    return this.orgo.outbox(u);
  }
  @Post('orgo/retry/:id/preview') retryPreview(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orgo.previewRetry(u, id);
  }
  @Post('orgo/objects/:id/retry') retryObject(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.orgo.retryObject(u, id, b);
  }
  @Get('orgo/bootstrap')
  @Header('Cache-Control', 'private, no-store')
  bootstrapStatus() {
    return this.orgo.bootstrapStatus();
  }
  @Get('orgo/refresh-status')
  @Header('Cache-Control', 'private, no-store')
  refreshStatus(@CurrentUser() u: Actor) {
    return this.orgo.refreshStatus(u);
  }
  @Post('orgo/refresh') refresh(@CurrentUser() u: Actor) {
    return this.orgo.refresh(u);
  }
  @Get(':id/photo') @Header('Cache-Control', 'private, no-store') async photo(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const photo = await this.orgo.photo(u, id);
    return new StreamableFile(photo.bytes, { type: photo.type });
  }
  @Get(':id/context')
  @Header('Cache-Control', 'private, no-store')
  memberContext(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.members.dashboard(u, id);
  }
  @Get(':id/fees') @Header('Cache-Control', 'private, no-store') fees(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.members.memberFees(u, id);
  }
  @Post(':id/photo') savePhoto(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.orgo.savePhoto(u, id, b);
  }
  @Post(':id/orgo-profile') orgoProfile(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.orgo.saveProfile(u, id, b);
  }
  @Post(':id/conflicts') conflict(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.orgo.resolve(u, id, b);
  }
  @Post('orgo/import') import(@CurrentUser() u: Actor, @Body() b: unknown) {
    return this.orgo.import(u, b);
  }
  @Post('orgo/retry/:id') retry(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.orgo.retry(u, id, b);
  }
  @Get('structures/preview')
  @Header('Cache-Control', 'private, no-store')
  structurePreview(@CurrentUser() u: Actor) {
    return this.members.structurePreview(u);
  }
  @Post('structures/confirm') structureConfirm(
    @CurrentUser() u: Actor,
    @Body() b: unknown,
  ) {
    return this.members.confirmStructures(u, b);
  }
  @Post('progression') settings(@CurrentUser() u: Actor, @Body() b: unknown) {
    return this.members.progressionSettings(u, b);
  }
  @Post('units') unit(@CurrentUser() u: Actor, @Body() b: unknown) {
    return this.members.createUnit(u, b);
  }
  @Post('units/:id/archive') archive(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.members.archiveUnit(u, id);
  }
  @Post() create(@CurrentUser() u: Actor, @Body() b: unknown) {
    return this.admissions.submit(b, u);
  }
  @Get(':id') @Header('Cache-Control', 'private, no-store') detail(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.members.detail(u, id);
  }
  @Post(':id') update(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.members.updateMember(u, id, b);
  }
  @Post(':id/orgo-link') link(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.orgo.link(u, id, b);
  }
  @Post(':id/notes') note(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.members.note(u, id, b);
  }
  @Post(':id/transfer') transfer(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.members.transfer(u, id, b);
  }
  @Post(':id/lifecycle') lifecycle(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.members.lifecycle(u, id, b);
  }
  @Post(':id/assignments') assignment(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.members.assignment(u, id, b);
  }
  @Post(':id/assignments/:assignmentId/end') end(
    @CurrentUser() u: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
  ) {
    return this.members.endAssignment(u, id, assignmentId);
  }
}
