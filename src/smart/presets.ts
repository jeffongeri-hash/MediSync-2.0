// Public sandbox issuers. Token and authorize URLs come from {iss}/.well-known/smart-configuration.
// readScopes, when set, is the default for that preset. SMART_<NAME>_SCOPE replaces it.

export type SandboxPreset = {
  id: string;
  label: string;
  iss: string;
  /** Used when SMART_<NAME>_SCOPE is empty. Epic and SMART Health IT keep patient/*.read. */
  readScopes?: string;
};

/**
 * Oracle Health Code Console provider apps (SMART v2) grant user product APIs (`user/<Type>.crus`),
 * not SMART v1 `patient/<Type>.read`. Asking for the v1 scopes returns only `fhirUser launch openid`
 * and then 403 on Patient. This is the set that authorized against a Provider / Public PKCE app.
 * Add `user/Medication.crus` via SMART_ORACLE_SCOPE when the registration includes Medication.
 */
export const ORACLE_PROVIDER_SCOPES = [
  "user/Patient.crus",
  "user/Condition.crus",
  "user/MedicationRequest.crus",
  "user/AllergyIntolerance.crus",
  "user/Encounter.crus",
  "user/Immunization.crus",
  "user/DocumentReference.crus",
].join(" ");

export const SANDBOX_PRESETS: Record<string, SandboxPreset> = {
  epic: {
    id: "epic",
    label: "Epic sandbox",
    iss: "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4",
  },
  "oracle-secure": {
    id: "oracle-secure",
    label: "Oracle Health secure sandbox",
    iss: "https://fhir-ehr-code.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d",
    readScopes: ORACLE_PROVIDER_SCOPES,
  },
  "oracle-open": {
    id: "oracle-open",
    label: "Oracle Health open sandbox",
    iss: "https://fhir-open.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d",
    readScopes: ORACLE_PROVIDER_SCOPES,
  },
  smart: {
    id: "smart",
    label: "SMART Health IT sandbox",
    iss: "https://launch.smarthealthit.org/v/r4/fhir",
  },
};

export function sandboxPreset(id: string | undefined): SandboxPreset | undefined {
  if (!id) return undefined;
  return SANDBOX_PRESETS[id.trim().toLowerCase()];
}

export const wellKnownUrl = (iss: string) =>
  `${iss.replace(/\/+$/, "")}/.well-known/smart-configuration`;
