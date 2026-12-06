import { NextRequest } from "next/server";
import {
  type EditSessionRun,
  ObjectRouteError,
  type TreeRequestContext,
  handleObjectRequest,
  readObjectRouteBody,
  requireObjectPath,
  requireString,
} from "@/lib/api/object-route";
import { digestPreimage, mintPlanToken } from "@/lib/api/object-edit-plan-token";
import {
  type EditAddress,
  packageEdit,
  packageFingerprint,
  READ_ONLY_EDIT_REFUSAL,
  stampPackagePlan,
} from "@/lib/api/object-edit-session";
import { sourceModel } from "@/lib/api/object-source";
import { EDIT_BODY_BYTE_LIMIT, EDIT_CHARACTER_LIMIT } from "@/lib/db/object-edit";
import { requireEditableKind } from "@/lib/db/object-kinds";
import { readObjectEditPlan, readObjectEditRefusal } from "@/lib/db/operations/provider-text";

export const dynamic = "force-dynamic";

/**
 * `POST /api/db/objects/edit-plan`: the BUILD half of the object edit path (#789 Phase 3,
 * discussion #778).
 *
 * It takes the reader's edited text for ONE part and answers what an apply WOULD send: a plan
 * pinning the exact bytes, the definition the build read, and a token sealing the two together.
 * It executes nothing, it writes nothing, and it EMITS NO AUDIT EVENT: it is a read, every other
 * read in this product is unaudited, and auditing one read of nine would be a signal an operator
 * would misread. The apply route is where this product's first record of a user's write lives.
 *
 * TWO ROUTES RATHER THAN ONE WITH A `phase` FIELD, so the audit's two events are a property of
 * WHICH HANDLER RAN rather than of a runtime branch, and so `edit-apply/route.ts` can be read on
 * its own to see everything it does.
 *
 * A FLAT SIBLING OF THE OTHER EIGHT and never `objects/edit/plan`. The census in
 * `tests/api/db-objects.test.ts` enumerates DIRECT children of `src/app/api/db/objects/` that hold
 * a `route.ts`, so a nested pair would leave `edit/` with no `route.ts`, the census would filter it
 * out, and two new provider-reaching routes would be uncensused and unasserted for the 401 path
 * while the census kept passing.
 *
 * NO ADMIN GATE, and the ruling is MEASURED rather than preferred. Measured end to end with three
 * controls: a `user`-role session created and dropped a function through `POST /api/db/query`, both
 * with an inline caller-supplied connection carrying superuser credentials and with a managed seed
 * connection whose roles admit `*`, while the same cookie was refused 403 at
 * `POST /api/db/maintenance` and a seed scoped to `admin` refused it 403. So the role decides WHICH
 * connection may be opened and nothing about what may be done with it, and an admin gate here would
 * remove no capability while teaching an operator that Studio restricts DDL. This route inherits
 * the seed role filter FOR FREE by going through `resolveServedConnection`, and it adds no role test of
 * its own. `POST /api/db/maintenance` stays the only admin-gated route that reaches a user's
 * database. THE LIMIT IS RECORDED WITH THE RULING: that measurement covers SQL engines, which is
 * two of the three day-one engines, and Redis was NOT probed, so for Redis the ruling is inherited
 * rather than measured and the plan token is doing real work there.
 *
 * `readObjectRouteBody` rather than the handler's default body read, because the default answers
 * `{ error: "Empty request body" }` at 400 for a body the framework TRUNCATED at 10,485,760 bytes.
 * A caller reading that sentence has no way to learn that the fix is to send less.
 *
 * A provider package's engine whose package offers `objects.edit` answers only what an apply would
 * send, and Studio decides the rest (`packagePlan` below).
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/objects/edit-plan",
    (open, body, context) => packagePlan(open, body, context, req.signal),
    {
      request: "editPlan",
      readBody: (request) => readObjectRouteBody(request, EDIT_BODY_BYTE_LIMIT),
    },
  );
}

/**
 * The CHARACTER bound on the submitted text, and not the byte bound:
 * `readObjectRouteBody` has already held the whole body to `EDIT_BODY_BYTE_LIMIT`, and this is the
 * separate question of how long ONE part may be. The two are different numbers for a measured
 * reason: one part of 1,000,000 UTF-16 code units is up to 6 MB once JSON-escaped, so a body inside
 * the byte bound can still carry a part above this one.
 */
function assertSubmittableText(text: string): void {
  if (text.length > EDIT_CHARACTER_LIMIT) {
    throw new ObjectRouteError(
      `this edit is ${text.length} characters and this route carries at most ${EDIT_CHARACTER_LIMIT}`,
      413,
    );
  }
}

/**
 * The plan of a provider package's engine, whose package offers `objects.edit`: the package answers what an apply would
 * send, and Studio decides everything else, in this order.
 *
 * 1. THE BODY AND THE CHARACTER BOUND, before any open.
 * 2. READ-ONLY MODE, before any open: a connection whose read-only switch is on (`readOnly: true`) is answered
 *    `built: false` with Studio's refusal (`READ_ONLY_EDIT_REFUSAL`), so the package is neither opened nor called and
 *    no plan exists to apply. It answers before the open's own check of the mode (`assertReadOnlyHonoured` in
 *    src/lib/db/open-check.ts), whatever the engine's write reach, and both refuse.
 * 3. THE OPEN, then EDITABILITY on the opened session's object model (`requireEditableKind`).
 * 4. THE PLAN CALL, through the host core (`packageEdit` in src/lib/api/object-edit-session.ts), which refuses before
 *    the call a kind or path the model does not admit, and refuses as the package's defect an answer off its form: a
 *    plan whose steps do not render the reader's text, a unit past `EDIT_PLAN_EXECUTABLE_LIMIT`, a preimage past
 *    `EDIT_CHARACTER_LIMIT` or cut, or a sentence or one-line datum holding a control, separator or format character,
 *    a zero-width joiner included, which is refused as unreadable since a preview cannot show it. No token is minted
 *    for any of them.
 * 5. A REFUSAL reaches the client with its sentences as the record grants the package its words
 *    (`readObjectEditRefusal`).
 * 6. THE PLAN'S IDENTITY IS STUDIO'S (`stampPackagePlan`): its version, id and time, the engine's id, the address the
 *    request named and the fingerprint of the connection this request resolved (`packageFingerprint`), so a package can
 *    neither address a plan to another object nor name a server. Its revision's reason reaches the client as the record
 *    grants (`readObjectEditPlan`), and the plan the client holds is the one sealed.
 * 7. THE MINT, last: the seal names the server, the Studio session that built the plan and the digest of the text the
 *    plan read (`digestPreimage`), which the apply compares the part's current text with before it sends anything.
 */
async function packagePlan(
  open: Parameters<EditSessionRun>[0],
  body: Record<string, unknown>,
  context: TreeRequestContext,
  caller: AbortSignal,
): Promise<unknown> {
  const address: EditAddress = {
    path: requireObjectPath(body),
    kind: requireString(body, "kind"),
    partId: requireString(body, "partId"),
  };
  const text = requireString(body, "text");
  assertSubmittableText(text);
  if (context.connection.readOnly === true) return { built: false, refusal: READ_ONLY_EDIT_REFUSAL };

  const target = await open();
  const { engine } = context;
  requireEditableKind(sourceModel(target.session), address.kind, {
    displayName: engine.displayName,
    // A package's engine has no bundled type for the refusal to name its provider by.
    type: undefined,
  });
  const answer = await packageEdit(target, caller, context.route).plan(address, text);
  if (!answer.built) return { built: false, refusal: readObjectEditRefusal(context.words, answer.refusal) };

  const fingerprint = await packageFingerprint(context.connection, engine);
  const plan = readObjectEditPlan(context.words, stampPackagePlan(answer, address, engine.id, fingerprint));
  const preimage = await digestPreimage(answer.preimage.text);
  return {
    built: true,
    plan,
    preimage: answer.preimage,
    planToken: await mintPlanToken(plan, { session: context.session, preimage }),
  };
}
