import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { CheckoutService } from './checkout.service';

@Controller('checkout')
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Public()
  @Get('quote/:slug')
  quote(@Param('slug') slug: string, @Query('couponCode') couponCode?: string) {
    return this.checkoutService.quote(slug, couponCode);
  }

  @Public()
  @Post('quote-cart')
  quoteCart(@Req() req: any, @Body() body: any) {
    return this.checkoutService.quoteCart(body, req.user?.id);
  }

  @Public()
  @Post('orders')
  create(@Req() req: any, @Body() body: any) {
    return this.checkoutService.create(req.user?.id, body);
  }

  @Public()
  @Post('orders/:orderId/confirm')
  confirm(@Req() req: any, @Param('orderId') orderId: string, @Body() body: any) {
    // Prova de posse: sessão do comprador dono ou checkoutToken
    // emitido na criação do pedido (orderId sozinho não basta).
    return this.checkoutService.confirm(orderId, {
      userId: req.user?.id,
      checkoutToken: body?.checkoutToken,
    });
  }
}