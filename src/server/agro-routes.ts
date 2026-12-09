import { requireAuth } from './auth.js';
import { getActiveCompanyId } from './forms-companies.js';
import { isAdm, type PublicUser } from './users.js';
import { listAgroBotRecipients } from './agro-bot-recipients.js';
import { listAgroCatalog } from './agro-catalog.js';
import { agroBotFields, agroTabKind } from './agro-bot-fields.js';
import { removeAgroPreset, sendAgroBotPresetNow, syncAgroBotQuestionnaire } from './agro-bot.js';
import { listAgroPresets, saveAgroPreset } from './agro-presets.js';
import {
  agroOverview,
  closePlanting,
  deleteCost,
  deleteDelivery,
  deleteHarvest,
  deletePlanting,
  groupDeliveriesSale,
  saveCost,
  saveDelivery,
  saveHarvest,
  savePlanting,
} from './agro.js';
import { agroDashboard } from './agro-dashboard.js';
import { parseDatePeriod } from './date-period.js';
import { deleteDeliveryPoint, saveDeliveryPoint } from './agro-delivery-points.js';
import {
  deleteAgroPlot,
  deleteAgroProducer,
  deleteAgroProperty,
  listAgroSettings,
  saveAgroPlot,
  saveAgroProducer,
  saveAgroProperty,
} from './agro-settings.js';
import { json, route, type Ctx } from './http.js';

function companyIdOf(user: PublicUser): string {
  if (!isAdm(user) && user.companyOdooId.trim()) return user.companyOdooId.trim();
  return getActiveCompanyId();
}

function body(ctx: Ctx): Record<string, unknown> {
  return ctx.body && typeof ctx.body === 'object' ? (ctx.body as Record<string, unknown>) : {};
}

function fail(ctx: Ctx, error: unknown, status = 400): void {
  const message = error instanceof Error ? error.message : 'Erro interno';
  json(ctx.res, status, { error: message });
}

export function registerAgroRoutes(): void {
  route('GET', '/api/agro', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, await agroOverview(companyIdOf(user)));
    } catch (error) {
      fail(ctx, error, 500);
    }
  });

  route('GET', '/api/agro/dashboard', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      const productId = String(ctx.query.get('productId') || '').trim();
      const producerId = String(ctx.query.get('producerId') || '').trim();
      json(ctx.res, 200, await agroDashboard(companyIdOf(user), parseDatePeriod(ctx.query), productId, producerId));
    } catch (error) {
      fail(ctx, error, 500);
    }
  });

  route('GET', '/api/agro/settings', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, await listAgroSettings(companyIdOf(user)));
    } catch (error) {
      fail(ctx, error, 500);
    }
  });

  route('POST', '/api/agro/costs', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveCost(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/costs/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveCost(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/costs/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteCost(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/producers', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveAgroProducer(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/producers/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveAgroProducer(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/producers/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteAgroProducer(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/properties', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveAgroProperty(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/properties/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveAgroProperty(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/properties/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteAgroProperty(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/delivery-points', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveDeliveryPoint(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/delivery-points/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveDeliveryPoint(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/delivery-points/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteDeliveryPoint(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/plots', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveAgroPlot(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/plots/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveAgroPlot(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/plots/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteAgroPlot(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/plantings', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await savePlanting(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/plantings/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await savePlanting(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/plantings/:id/close', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await closePlanting(companyIdOf(user), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/plantings/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deletePlanting(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/harvests', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveHarvest(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/harvests/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveHarvest(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/harvests/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteHarvest(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/deliveries', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveDelivery(companyIdOf(user), body(ctx)) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/deliveries/group-sale', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      const payload = body(ctx);
      json(ctx.res, 200, await groupDeliveriesSale(companyIdOf(user), payload.deliveryIds));
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/deliveries/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, { item: await saveDelivery(companyIdOf(user), body(ctx), ctx.params.id) });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('GET', '/api/agro/presets', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      const companyId = companyIdOf(user);
      const kind = agroTabKind(String(ctx.query.get('kind') || ''));
      const [catalog, items, recipients] = await Promise.all([
        listAgroCatalog(companyId),
        listAgroPresets(companyId, kind),
        listAgroBotRecipients(companyId),
      ]);
      json(ctx.res, 200, {
        kind,
        fields: agroBotFields(kind),
        items,
        recipients,
        catalog: {
          producers: catalog.producers,
          products: catalog.products,
          buyers: catalog.buyers,
        },
      });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/presets', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      const companyId = companyIdOf(user);
      const preset = await saveAgroPreset(companyId, body(ctx));
      await syncAgroBotQuestionnaire(preset);
      json(ctx.res, 200, { item: preset });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('PUT', '/api/agro/presets/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      const companyId = companyIdOf(user);
      const preset = await saveAgroPreset(companyId, body(ctx), ctx.params.id);
      await syncAgroBotQuestionnaire(preset);
      json(ctx.res, 200, { item: preset });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('POST', '/api/agro/presets/:id/bot-send', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      json(ctx.res, 200, await sendAgroBotPresetNow(companyIdOf(user), ctx.params.id));
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/presets/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await removeAgroPreset(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });

  route('DELETE', '/api/agro/deliveries/:id', async (ctx) => {
    const user = await requireAuth(ctx);
    if (!user) return;
    try {
      await deleteDelivery(companyIdOf(user), ctx.params.id);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      fail(ctx, error);
    }
  });
}
