import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { createSource, toApiError } from "@/lib/database/sources";
import { createSheetsApi } from "@/lib/google/sheets";
import { runSync } from "@/lib/sheets/run-sync";
import { createSourceSchema } from "@/lib/validation/sheets";

/** Creates the source, then runs the initial import. A failed import leaves the source in ERROR with a message. */
export const POST = withUser(async ({ user, req, ip }) => {
  const body = createSourceSchema.parse(await req.json().catch(() => ({})));
  try {
    const api = await createSheetsApi({ userId: user.id, connectionId: body.connectionId });
    const source = await createSource(user.id, body, api);
    await writeAudit({ userId: user.id, action: "sheets.source_created", entityType: "SheetSource", entityId: source.id, ip });
    const sync = await runSync(source.id, { api });
    return json({ sourceId: source.id, sync }, 201);
  } catch (err) {
    throw toApiError(err);
  }
}, { limit: 10 });
