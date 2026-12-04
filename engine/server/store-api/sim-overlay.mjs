// طبقة المحاكاة على store/settings — الوضع المحلي (mock) فقط:
//  - user  ← حساب المحاكاة إن حمل الطلب JWT صالحًا (SSR يرسله من كوكي token، والمتصفح من SDK)،
//            فيرى Salla.config.user = عميل، ويتطابق مع sub في التوكن كما يفحص SDK.
//  - login.url ← صفحة الحسابات المحلية بدل accounts.salla.com (iframe نافذة الدخول)؛ نفس
//            origin المتجر فيقبل salla-login-modal رسائلها (isTrustedMessage).
import { commerceProfile } from './simulation-commerce.mjs';
import { accountFromRequest, configUser, localLoyalty } from './simulation.mjs';
import { originFor } from './overlays.mjs';

export const ACCOUNTS_PATH = '/__studio/accounts';

export function simulationOverlay(ctx, status, body) {
  if (status >= 400 || !body?.data) return body;
  if (process.env.STUDIO_SIM_DISABLE === '1') return body;
  // الوضع الحي: نافذة الدخول الحقيقية (login.url = accounts.salla.com) والمستخدم كما تعيده سلة للتوكن.
  if (ctx.mode !== 'mock') return body;
  if (/^\/loyalty\/?$/.test(ctx.apiPath) && (ctx.req?.method || 'GET') === 'GET') {
    if (body.success === false || typeof body.data !== 'object' || Array.isArray(body.data)) return body;
    // The program must already exist in recorded data. Never invent an enabled program/rules,
    // and never publish a fixture's recorded customer or their completed actions to a visitor.
    const account = accountFromRequest(ctx.req, ctx.storeId);
    const local = account ? localLoyalty(account) : { balance: 0, completed: [] };
    const program = structuredClone(body.data);
    return { ...body, data: { ...program,
      customer: account ? { id: account.id, first_name: account.first_name, last_name: account.last_name,
        email: account.email || '', loyalty_program_points: local.balance } : null,
      ...(Array.isArray(program.points) ? { points: program.points.map(point => ({ ...point,
        is_completed: Boolean(account && local.completed.includes(point?.key)),
      })) } : {}),
    } };
  }
  if (!/^\/store\/settings\/?$/.test(ctx.apiPath)) return body;
  const data = { ...body.data };
  data.login = { ...(data.login || {}), url: `${originFor(ctx.req)}${ACCOUNTS_PATH}/${ctx.storeId}`, mode: 'sessionless' };
  const commerce = commerceProfile(ctx.storeId);
  if (commerce.currency) data.user = { ...(data.user || {}), currency_code: commerce.currency };
  data.simulation_pricing = commerce;
  const account = accountFromRequest(ctx.req, ctx.storeId);
  if (account) data.user = configUser(account, data.user || {}, ctx.storeId);
  return { ...body, data };
}
