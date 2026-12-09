// Public sandbox issuers. Token and authorize URLs come from {iss}/.well-known/smart-configuration.
// Read scopes stay the app default unless SMART_<NAME>_SCOPE is set.

export type SandboxPreset = {
  id: string;
  label: string;
  iss: string;
};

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
  },
  "oracle-open": {
    id: "oracle-open",
    label: "Oracle Health open sandbox",
    iss: "https://fhir-open.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d",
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
