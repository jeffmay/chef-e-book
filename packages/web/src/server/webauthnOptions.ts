import { Companion } from "@recipe-book/shared";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { type } from "arktype";

const Transport = type("'ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb'");
const Hint = type("'hybrid' | 'security-key' | 'client-device'");
const Descriptor = type({
  id: "string",
  type: "'public-key'",
  "transports?": Transport.array(),
});
const Extensions = type({
  "appid?": "string",
  "credProps?": "boolean",
  "hmacCreateSecret?": "boolean",
  "minPinLength?": "boolean",
});

/** The WebAuthn creation options a server sends, checked before they reach the authenticator. */
export const PasskeyCreationOptions = Companion(
  "PasskeyCreationOptions",
  type({
    rp: { name: "string", "id?": "string" },
    user: { id: "string", name: "string", displayName: "string" },
    challenge: "string",
    pubKeyCredParams: type({ alg: "number", type: "'public-key'" }).array(),
    "timeout?": "number",
    "excludeCredentials?": Descriptor.array(),
    "authenticatorSelection?": {
      "authenticatorAttachment?": "'cross-platform' | 'platform'",
      "requireResidentKey?": "boolean",
      "residentKey?": "'discouraged' | 'preferred' | 'required'",
      "userVerification?": "'discouraged' | 'preferred' | 'required'",
    },
    "hints?": Hint.array(),
    "attestation?": "'direct' | 'enterprise' | 'indirect' | 'none'",
    "attestationFormats?": type(
      "'fido-u2f' | 'packed' | 'android-safetynet' | 'android-key' | 'tpm' | 'apple' | 'none'",
    ).array(),
    "extensions?": Extensions,
  }),
);

/** The WebAuthn request options a server sends to log in. */
export const PasskeyRequestOptions = Companion(
  "PasskeyRequestOptions",
  type({
    challenge: "string",
    "timeout?": "number",
    "rpId?": "string",
    "allowCredentials?": Descriptor.array(),
    "userVerification?": "'discouraged' | 'preferred' | 'required'",
    "hints?": Hint.array(),
    "extensions?": Extensions,
  }),
);

// The checked shapes must be ones the library accepts.
export const creationOptionsFit: (
  options: typeof PasskeyCreationOptions.type.infer,
) => PublicKeyCredentialCreationOptionsJSON = (options) => options;
export const requestOptionsFit: (
  options: typeof PasskeyRequestOptions.type.infer,
) => PublicKeyCredentialRequestOptionsJSON = (options) => options;
