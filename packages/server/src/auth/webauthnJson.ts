import { Companion } from "@recipe-book/shared";
import { type } from "arktype";

/**
 * The shapes the browser sends back from `navigator.credentials.create()` / `.get()` (as
 * `@simplewebauthn/browser` serializes them). Validated here before the WebAuthn library sees them;
 * the library then checks every signature and value inside.
 */
const Transport = type("'ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb'");
const Attachment = type("'platform' | 'cross-platform'");

export const RegistrationResponse = Companion(
  "RegistrationResponse",
  type({
    id: "string > 0",
    rawId: "string > 0",
    type: "'public-key'",
    response: {
      clientDataJSON: "string > 0",
      attestationObject: "string > 0",
      "authenticatorData?": "string",
      "transports?": Transport.array(),
      "publicKeyAlgorithm?": "number",
      "publicKey?": "string",
    },
    clientExtensionResults: "object",
    "authenticatorAttachment?": Attachment,
  }),
);
export type RegistrationResponse = typeof RegistrationResponse.type.infer;

export const AuthenticationResponse = Companion(
  "AuthenticationResponse",
  type({
    id: "string > 0",
    rawId: "string > 0",
    type: "'public-key'",
    response: {
      clientDataJSON: "string > 0",
      authenticatorData: "string > 0",
      signature: "string > 0",
      "userHandle?": "string",
    },
    clientExtensionResults: "object",
    "authenticatorAttachment?": Attachment,
  }),
);
export type AuthenticationResponse = typeof AuthenticationResponse.type.infer;
