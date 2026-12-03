import {
  packageEconomics,
  validatePackagesInput,
  PACKAGE_SLOTS,
  type PackageSlot,
} from '../../../../src/lib/packages/packages';
import { handleAdminError, jsonError, jsonOk, requireAdmin } from '../../../../src/lib/server/adminApi';
import { StockConflictError, readPackages, savePackages } from '../../../../src/lib/server/packagesRepository';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

/** GET /api/admin/packages — packages with economics (owner only: includes cost of goods). */
export async function GET(request: Request) {
  const auth = await requireAdmin(request, { permission: 'catalog.manage' });
  if ('response' in auth) return auth.response;
  try {
    const packages = await readPackages();
    const economics = Object.fromEntries(PACKAGE_SLOTS.map((s) => [s, packageEconomics(packages[s])]));
    return jsonOk({ packages, economics });
  } catch (err) {
    return handleAdminError(err);
  }
}

function parseOpenedStock(body: unknown): Record<PackageSlot, number> | null {
  const raw = (body as { openedStock?: Record<string, unknown> } | null)?.openedStock;
  const out = {} as Record<PackageSlot, number>;
  for (const slot of PACKAGE_SLOTS) {
    const n = raw?.[slot];
    if (typeof n !== 'number' || !Number.isFinite(n)) return null;
    out[slot] = n;
  }
  return out;
}

/** PUT /api/admin/packages — save all three packages (prices, cost, stock, badges, enabled, default). */
export async function PUT(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'catalog.manage' });
  if ('response' in auth) return auth.response;

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);
  const body = parsedBody.body;
  const parsed = validatePackagesInput(body);
  if (!parsed.ok) return jsonError(parsed.error, 400);
  const openedStock = parseOpenedStock(body);
  if (!openedStock) return jsonError('This page is out of date. Reload it and save again.', 400);

  try {
    const packages = await savePackages(parsed.value, openedStock, auth.actor);
    const economics = Object.fromEntries(PACKAGE_SLOTS.map((s) => [s, packageEconomics(packages[s])]));
    return jsonOk({ packages, economics });
  } catch (err) {
    if (err instanceof StockConflictError) return jsonError(err.message, 409);
    return handleAdminError(err);
  }
}
