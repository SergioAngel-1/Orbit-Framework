import {
  authCookieName,
  refreshCookieName,
  sessionCookieNames,
} from "@/lib/auth/cookie-names";
import {
  appendSessionMigration,
  sessionCookieOptions,
  refreshCookieOptions,
  expiredCookieOptions,
} from "@/lib/security/cookies";
import { NextResponse, after } from "next/server";
import { BodyTooLarge, bodyTooLarge, readJsonBody } from "@/lib/api/body";
import { cookies } from "next/headers";
import { fetchGraphQL } from "@/lib/graphql-client";
import { REGISTER_USER_MUTATION, LOGIN_MUTATION } from "@/lib/auth/mutations";
import { registerSchema } from "@/lib/validation/auth";
import { REFRESH_TOKEN_MAX_AGE } from "@/lib/auth/constants";
import { getTokenMaxAgeSeconds } from "@/lib/auth/jwt";
import { guardMutation } from "@/lib/api/guard";
import { syncAuthenticatedCart } from "@/lib/woocommerce/cart-session";
import { claimGuestOrder } from "@/lib/checkout/guest-order-claim";
import { linkConsentReceipt } from "@/lib/analytics/consent-ledger";
import { logger } from "@/lib/observability/logger";
import type { RegisterResponse, LoginResponse } from "@/types/auth";
import { authEmailLocale, authEmailUrl } from "@/lib/auth/email-links";
import { getSiteConfig } from "@/lib/config";
import { attachPhoneToAccount, isPhoneAvailable } from "@/lib/auth/phone-account";
import { wpFetch } from "@/lib/wordpress/internal-fetch";
import { getGeoPack } from "@/lib/geo";
import { isModuleEnabled } from "@/lib/config/modules";
import { identityPolicy } from "@/lib/customer/policy";
import { attachIdentity, isDocumentAvailable } from "@/lib/customer/identity-api";
import { checkDocument } from "@/lib/validation/identity";
import { attributeReferral } from "@/lib/loyalty/server";
import { normalizeReferralCode } from "@/lib/loyalty/referral-code";
import { REF_COOKIE } from "@/lib/loyalty/ref-cookie";
import { withHostScope } from "@/lib/hosts/route";

export const dynamic = "force-dynamic";

/**
 * Dispara el email de verificación tras el registro (best-effort). La política
 * es OPCIONAL: NO bloquea el uso de la cuenta; solo inicia el flujo para que el
 * usuario pueda verificar cuando quiera (UI en /verify-email + reenvío). Un
 * fallo de envío no rompe el registro. El registro la lanza en `after()`: es un
 * arranque de WordPress más el envío SMTP, y el alta no necesita esperarlo.
 */
async function sendVerificationEmail(authToken: string, locale: string): Promise<void> {
  try {
    const res = await wpFetch(`/wp-json/hwe/v1/auth/send-verification`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        verification_url: authEmailUrl("/verify-email", locale),
        locale,
      }),
    });
    // WordPress contesta 502 si wp_mail() falla (SMTP caído o mal configurado):
    // no rompe el registro, pero tampoco pasa en silencio.
    if (!res.ok) {
      logger.warn(
        { event: "auth.register.send_verification_failed", status: res.status },
        "WordPress no pudo enviar el email de verificación tras el registro",
      );
    }
  } catch (error) {
    logger.warn(
      {
        event: "auth.register.send_verification_failed",
        err: error instanceof Error ? error.message : error,
      },
      "No se pudo enviar el email de verificación tras el registro",
    );
  }
}

/**
 * Retira la cookie `hwe_ref`: la atribución ya se intentó (o no hay a quién
 * atribuir) y no volvería a usarse en este navegador.
 */
async function forgetReferralCookie(): Promise<void> {
  const store = await cookies();
  store.set(REF_COOKIE, "", expiredCookieOptions("/"));
}

/**
 * Atribuye la cuenta recién creada al dueño del código de referido. Es
 * BEST-EFFORT: `attributeReferral` no lanza (normaliza los fallos), y aun así
 * aquí se blinda con `try` para que nada impida retirar la cookie ni romper el
 * alta. Nunca se registra el código ni el email: solo el id y el motivo.
 */
async function attributeRegistrationReferral(
  userId: number,
  code: string,
): Promise<void> {
  try {
    const result = await attributeReferral(userId, code);
    if (result.ok) {
      logger.info(
        { event: "auth.register.referral_attributed", userId },
        "Cuenta atribuida al código de referido",
      );
    } else if (result.reason === "unavailable") {
      logger.error(
        {
          event: "auth.register.referral_not_attributed",
          reason: result.reason,
          userId,
        },
        "No se pudo atribuir el referido: WordPress no respondió",
      );
    } else {
      logger.warn(
        {
          event: "auth.register.referral_not_attributed",
          reason: result.reason,
          userId,
        },
        "El referido no se atribuyó (código no válido o cuenta ya referida)",
      );
    }
  } catch (error) {
    logger.error(
      {
        event: "auth.register.referral_not_attributed",
        reason: "exception",
        userId,
        err: error instanceof Error ? error.name : "error",
      },
      "La atribución del referido lanzó; el registro continúa",
    );
  } finally {
    // La cookie ya cumplió su función, salga como salga la atribución.
    await forgetReferralCookie();
  }
}

/**
 * POST /api/auth/register
 * Crea un usuario (requiere registro habilitado en WordPress) y, si tiene éxito,
 * inicia sesión automáticamente fijando las cookies httpOnly.
 */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "register", limit: 5, windowSeconds: 60, strict: true },
  });
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    logger.warn({ event: "auth.register.invalid_json" }, "JSON inválido en register");
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    logger.warn(
      { event: "auth.register.validation_error" },
      "Validación fallida en register",
    );
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
      { status: 422 },
    );
  }

  // 0a) Documento y términos (módulo `customer-identity`): con el módulo apagado no
  //     se piden. El documento es único entre cuentas: se comprueba ANTES de crear
  //     el usuario, igual que el teléfono, para no dejar una cuenta a medias.
  // El paquete de país solo se lee con el módulo encendido: un registro normal no
  // depende de él.
  const config = await getSiteConfig();

  // 0b) Código de referido (módulo `loyalty` + «Referidos»): el cuerpo gana a la
  //     cookie que dejó el proxy. Con el módulo o «Referidos» apagados no se lee
  //     ninguno de los dos y no se llama a WordPress; la cookie puede quedarse
  //     (el proxy la deja siempre porque no conoce la config).
  const referralsEnabled =
    isModuleEnabled(config, "loyalty") &&
    config.loyalty?.points_enabled === true &&
    config.loyalty?.referrals_enabled === true;
  let referralCode: string | null = null;
  if (referralsEnabled) {
    const fromBody = parsed.data.referral_code;
    if (typeof fromBody === "string" && fromBody.trim() !== "") {
      // Presente en el cuerpo (aunque el formato sea inválido): no se cae a la
      // cookie. Un código inválido simplemente no atribuye nada.
      referralCode = normalizeReferralCode(fromBody);
    } else {
      referralCode = normalizeReferralCode((await cookies()).get(REF_COOKIE)?.value);
    }
  }

  const policy = identityPolicy(
    config,
    isModuleEnabled(config, "customer-identity")
      ? await getGeoPack()
      : { documentTypes: [] },
  );
  const identity = policy.enabled ? parsed.data.identity : undefined;
  if (policy.enabled) {
    const details: Record<string, string[]> = {};
    if (parsed.data.terms_accepted !== true) {
      details.terms_accepted = [
        "Debes aceptar los términos y condiciones para continuar.",
      ];
    }
    if (policy.documentTypes.length > 0) {
      const invalid = identity
        ? checkDocument(policy.documentTypes, identity)
        : "Documento requerido.";
      if (invalid) details.identity = [invalid];
    }
    if (Object.keys(details).length > 0) {
      return NextResponse.json({ error: "Datos inválidos.", details }, { status: 422 });
    }
  }

  // 0) Unicidad del documento y del teléfono: dos consultas a WordPress
  //    independientes, lanzadas a la vez ANTES de crear la cuenta. Las respuestas
  //    se evalúan en el mismo orden de siempre (documento, luego teléfono). El
  //    teléfono (opcional) solo se consulta con `auth.phone_login_enabled`; tras
  //    crear la cuenta, WordPress lo vuelve a comprobar al guardarlo.
  const phone = parsed.data.phone || "";
  const documentCheck =
    policy.enabled && identity
      ? isDocumentAvailable(identity.documentType, identity.documentNumber)
      : null;
  const phoneCheck =
    phone !== "" && config.auth.phone_login_enabled ? isPhoneAvailable(phone) : null;
  const [documentFree, phoneAvailable] = await Promise.all([documentCheck, phoneCheck]);

  if (documentCheck) {
    if (documentFree === null) {
      logger.error(
        { event: "auth.register.document_check_failed" },
        "No se pudo comprobar la unicidad del documento",
      );
      return NextResponse.json(
        { error: "Servicio de autenticación temporalmente no disponible." },
        { status: 503 },
      );
    }
    if (!documentFree) {
      const message = "Este documento ya está registrado.";
      return NextResponse.json(
        { error: message, details: { identity: [message] } },
        { status: 409 },
      );
    }
  }

  if (phone !== "") {
    if (!config.auth.phone_login_enabled) {
      return NextResponse.json(
        { error: "Datos inválidos.", details: { phone: ["No se admite teléfono."] } },
        { status: 422 },
      );
    }
    if (phoneAvailable === null) {
      return NextResponse.json(
        { error: "No se pudo comprobar el teléfono. Inténtalo de nuevo." },
        { status: 503 },
      );
    }
    if (!phoneAvailable) {
      return NextResponse.json(
        {
          error: "Ese teléfono ya está en uso.",
          details: { phone: ["Ese teléfono ya está en uso."] },
        },
        { status: 409 },
      );
    }
  }

  // 1) Crear el usuario. Se guarda el id real de WordPress que devuelve la
  //    mutación: la atribución del referido va con él y no depende del
  //    auto-login (si ese falla, la cuenta ya está atribuida).
  let newUserId: number | undefined;
  try {
    const registered = await fetchGraphQL<RegisterResponse>(REGISTER_USER_MUTATION, {
      variables: {
        username: parsed.data.username,
        email: parsed.data.email,
        password: parsed.data.password,
      },
      revalidate: 0,
    });
    newUserId = registered?.registerUser?.user?.databaseId;
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    const exists =
      message.includes("exist") ||
      message.includes("registrado") ||
      message.includes("already");
    logger.warn({ event: "auth.register.failed", exists }, "Registro fallido");
    return NextResponse.json(
      { error: exists ? "El usuario o email ya existe." : "No se pudo registrar." },
      { status: exists ? 409 : 400 },
    );
  }

  logger.info(
    { event: "auth.register.success", username: parsed.data.username },
    "Usuario creado",
  );

  // 1b) Atribución del referido: tras crear la cuenta, con su id real y como
  //     best-effort. Un fallo no cambia la respuesta del registro; la cookie se
  //     retira igualmente. No depende del auto-login (ni al revés): va a la vez y
  //     se espera antes de responder, salga como salga el login.
  const attribution = attributeAfterRegistration(referralCode, newUserId);

  // 2) Auto-login para dejar la sesión iniciada.
  try {
    const data = await fetchGraphQL<LoginResponse>(LOGIN_MUTATION, {
      variables: { username: parsed.data.username, password: parsed.data.password },
      revalidate: 0,
    });
    const { authToken, refreshToken, user } = data.login;
    const store = await cookies();
    store.set(
      authCookieName(),
      authToken,
      sessionCookieOptions(getTokenMaxAgeSeconds(authToken)),
    );
    store.set(
      refreshCookieName(),
      refreshToken,
      refreshCookieOptions(REFRESH_TOKEN_MAX_AGE),
    );
    logger.info(
      { event: "auth.register.auto_login", userId: user.id },
      "Auto-login post-registro exitoso",
    );

    // Inicia el flujo de verificación de email (opcional, no bloqueante): tras
    // responder. El token se pasa ya resuelto; la petición no hace falta.
    if (authToken) {
      const emailLocale = authEmailLocale(parsed.data.locale);
      after(() => sendVerificationEmail(authToken, emailLocale));
    }

    // Lo que queda antes de responder son escrituras independientes entre sí
    // (metadatos distintos de la cuenta, el carrito y el pedido de invitado):
    // van a la vez. Ninguna lanza.
    await Promise.all([
      // Teléfono de la cuenta: si no se pudo guardar (carrera con otro registro),
      // la cuenta ya existe y sigue sirviendo con el email; se registra.
      phone !== "" ? attachPhoneToAccount(user.databaseId, phone) : null,
      // Documento + aceptación de términos. Entre la comprobación de arriba y aquí
      // otra cuenta pudo quedarse el documento: es el único fallo que se registra
      // como tal. Si WordPress no responde, la cuenta sigue siendo válida: el
      // documento se pedirá en la cuenta o en el checkout, que lo aceptan
      // mientras esté vacío.
      policy.enabled ? saveIdentity(user.databaseId, identity) : null,
      // Ver `login`: carrito de la cuenta y pedido de invitado de este
      // navegador, antes de responder. Una cuenta nueva suele tener el carrito
      // vacío: lo que importa aquí es ligar el pedido que acaba de hacer.
      syncAuthenticatedCart(authToken),
      claimGuestOrder(user.databaseId),
      attribution,
    ]);
    // Liga el comprobante de consentimiento de este dispositivo a la cuenta
    // (módulo `consent-log`; en `after()`, no retrasa la respuesta).
    await linkConsentReceipt(request, user.databaseId);

    return appendSessionMigration(
      NextResponse.json({ user }, { status: 201 }),
      sessionCookieNames(),
      "set",
    );
  } catch {
    await attribution;
    logger.warn(
      { event: "auth.register.auto_login_failed" },
      "Usuario creado pero auto-login falló",
    );
    return NextResponse.json(
      { ok: true, message: "Usuario creado. Inicia sesión." },
      { status: 201 },
    );
  }
}

/**
 * Atribución del referido tras el alta (ver 1b). Nunca lanza: sin código no hace
 * nada, y sin id de la cuenta lo registra y retira la cookie.
 */
async function attributeAfterRegistration(
  referralCode: string | null,
  newUserId: number | undefined,
): Promise<void> {
  if (!referralCode) return;
  if (typeof newUserId === "number" && newUserId > 0) {
    await attributeRegistrationReferral(newUserId, referralCode);
    return;
  }
  logger.error(
    {
      event: "auth.register.referral_not_attributed",
      reason: "missing_user_id",
    },
    "No se pudo atribuir el referido: WordPress no devolvió el id de la cuenta",
  );
  await forgetReferralCookie();
}

/** Guarda documento y aceptación de términos en la cuenta recién creada (ver 2). */
async function saveIdentity(
  userId: number,
  identity: { documentType?: string; documentNumber?: string } | undefined,
): Promise<void> {
  const saved = await attachIdentity(userId, {
    documentType: identity?.documentType,
    documentNumber: identity?.documentNumber,
    termsAccepted: true,
  });
  if (!saved.ok) {
    logger.error(
      {
        event: "auth.register.identity_incomplete",
        userId,
        reason: saved.reason,
      },
      "Usuario creado pero no se pudo guardar el documento/aceptación",
    );
  }
}
