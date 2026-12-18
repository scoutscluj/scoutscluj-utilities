import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpException,
  Logger,
  Param,
  Post,
  Req,
  UseGuards,
  Optional,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { MembershipService } from './membership.service';
import { OrgoNationalWorker } from './orgo-national-worker.service';
import { PaymentCallbacksService } from './payment-callbacks.service';

@Controller('membership')
export class MembershipController {
  private readonly logger = new Logger(MembershipController.name);
  private readonly attempts = new Map<
    string,
    { count: number; until: number }
  >();
  constructor(
    private readonly membership: MembershipService,
    @Optional() private readonly callbacks?: PaymentCallbacksService,
    @Optional() private readonly nationalWorker?: OrgoNationalWorker,
  ) {}

  private rateLimit(request: Request) {
    const now = Date.now();
    for (const [key, item] of this.attempts)
      if (item.until < now) this.attempts.delete(key);
    const key = request.ip ?? 'unknown';
    const entry = this.attempts.get(key) ?? { count: 0, until: now + 60000 };
    if (entry.count >= 10 || this.attempts.size >= 10000)
      throw new HttpException(
        'Prea multe încercări. Reîncearcă mai târziu.',
        429,
      );
    entry.count++;
    this.attempts.set(key, entry);
  }

  @Get('catalog')
  @Header('Cache-Control', 'no-store')
  catalog() {
    return this.membership.catalog();
  }

  @Post('guest-checkout')
  guest(@Body() body: unknown, @Req() request: Request) {
    this.rateLimit(request);
    return this.membership.checkout(body);
  }

  @Post('guest-lookup')
  guestLookup(@Body() body: unknown, @Req() request: Request) {
    this.rateLimit(request);
    return this.membership.guestLookup(body);
  }

  @Get('status/:token')
  @Header('Cache-Control', 'no-store')
  status(@Param('token') token: string) {
    return this.membership.status(token);
  }

  @Post('restart')
  restart(@Body() body: { attemptToken?: string }, @Req() request: Request) {
    this.rateLimit(request);
    return this.membership.restart(body?.attemptToken ?? '');
  }

  @Post('netopia/notify')
  @HttpCode(200)
  async notify(
    @Body() body: unknown,
    @Headers('verification-token') token: string,
  ) {
    if (!Buffer.isBuffer(body) || !token) {
      this.logger.warn({
        event: 'netopia.ipn',
        timestamp: new Date().toISOString(),
        jwtValid: false,
        result: 'rejected',
        reason: !token ? 'missing_token' : 'missing_raw_body',
      });
      throw new HttpException('Notificare invalidă.', 400);
    }
    if (await this.callbacks?.dispatch('netopia', body, token))
      return { errorCode: 0 };
    return this.membership.notifyNetopia(body, token);
  }

  @Post('stripe/notify')
  @HttpCode(200)
  async stripeNotify(
    @Body() body: unknown,
    @Headers('stripe-signature') signature: string,
  ) {
    if (!Buffer.isBuffer(body) || !signature)
      throw new HttpException('Notificare invalidă.', 400);
    if (await this.callbacks?.dispatch('stripe', body, signature))
      return { received: true };
    return this.membership.notifyStripe(body, signature);
  }

  @UseGuards(AuthGuard)
  @Get('mine')
  @Header('Cache-Control', 'no-store')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.membership.mine(user);
  }

  @UseGuards(AuthGuard)
  @Post('checkout')
  checkout(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.checkout(body, user);
  }

  @UseGuards(AuthGuard)
  @Get('admin')
  @Header('Cache-Control', 'no-store')
  async dashboard(@CurrentUser() user: AuthenticatedUser) {
    const result = await this.membership.dashboard(user);
    this.membership.scheduleAutomaticRosterSync(user);
    return result;
  }

  @UseGuards(AuthGuard)
  @Post('roster/preview')
  rosterPreview(@CurrentUser() user: AuthenticatedUser) {
    return this.membership.rosterPreview(user);
  }

  @UseGuards(AuthGuard)
  @Post('roster/initialize')
  initializeRoster(@CurrentUser() user: AuthenticatedUser) {
    return this.membership.synchronizeRoster(user, 'initialization');
  }

  @UseGuards(AuthGuard)
  @Post('roster/sync')
  syncRoster(@CurrentUser() user: AuthenticatedUser) {
    return this.membership.synchronizeRoster(user, 'manual');
  }

  @UseGuards(AuthGuard)
  @Post('payment-provider')
  paymentProvider(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.membership.selectPaymentProvider(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('payment-provider/configuration')
  paymentProviderConfiguration(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.membership.configurePaymentProvider(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('payment-provider/processing-fee')
  processingFee(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.configureProcessingFee(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('national-items/:id/retry')
  retryOrgo(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.retryOrgo(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('periods')
  period(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.createPeriod(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('periods/:id/activate')
  activate(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.membership.activatePeriod(user, id);
  }

  @UseGuards(AuthGuard)
  @Post('obligations')
  obligation(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.createObligation(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('national-status')
  nationalStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.membership.refreshNational(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('national-status/batch')
  nationalStatusBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.membership.refreshNationalBatch(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('members/:id/national-status')
  memberNationalStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.membership.refreshMemberNational(user, id);
  }

  @UseGuards(AuthGuard)
  @Post('bank-receipts')
  receipt(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.bankReceipt(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('obligations/:id/fee-plan-preview')
  @Header('Cache-Control', 'no-store')
  feePlanPreview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.previewFeePlan(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('obligations/:id/fee-plan')
  feePlan(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.changeFeePlan(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('obligations/:id/review-preview')
  @Header('Cache-Control', 'no-store')
  reviewPreview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.membership.previewObligationReview(user, id);
  }

  @UseGuards(AuthGuard)
  @Post('obligations/:id/resolve-review')
  resolveReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.resolveObligationReview(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('receipts/:id/reconcile')
  reconcile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.reconcileReceipt(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('payouts')
  payout(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.recordPayout(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('checkouts/:id/close')
  close(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.closeAttempt(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('allocations')
  allocate(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.membership.allocate(user, body);
  }
  @UseGuards(AuthGuard)
  @Post('admission-allocations')
  allocateAdmission(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.membership.allocateAdmission(user, body);
  }
  @UseGuards(AuthGuard)
  @Post('admission-allocations/:id/reverse')
  reverseAdmission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.reverseAdmission(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('allocations/:id/reverse')
  reverse(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.reverse(user, id, body);
  }

  @UseGuards(AuthGuard)
  @Post('national-direct')
  directNational(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.membership.directNational(user, body);
  }

  @UseGuards(AuthGuard)
  @Post('national-batches')
  async batch(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const batch = await this.membership.nationalBatch(user, body);
    // The transaction has committed. The periodic worker also recovers interrupted runs.
    void this.nationalWorker?.run();
    return batch;
  }

  @UseGuards(AuthGuard)
  @Post('national-items/:id/confirm')
  confirm(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.membership.confirmOrgo(user, id, body);
  }
}
