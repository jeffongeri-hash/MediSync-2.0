// One profile per EHR. Adding a vendor is a profile: host match, sandbox iss, SMART notes, and a write
// rule per resource. Epic and Oracle Health defer the yes/no to the CapabilityStatement and keep their
// existing body shapers. eClinicalWorks and Veradigm follow their published FHIR docs.
import { oracleAllergyUpdate } from "@/ehr/oracle-allergy";
import { mergeUpdate, retarget, type ChartContext, type Json } from "@/ehr/shape";
import {
  CANONICAL_SYSTEMS,
  filterClinicalCodes,
  stripExtensions,
  translateResource,
} from "@/ehr/translate";
import { SYSTEM } from "@/mapping/systems";

export type VendorId = "epic" | "oracle" | "ecw" | "veradigm" | "generic";
export type WriteInteraction = "create" | "update";

/** capability: the server's CapabilityStatement decides. contract: documented, but not in /metadata. */
export type WriteMode =
  | { kind: "capability" }
  | { kind: "unsupported"; reason: string }
  | { kind: "contract"; reason: string; required: string[]; systems: readonly string[] };

export type ResourceRules = { create: WriteMode; update: WriteMode };

export type SandboxHost = { host: string; source: string; label: string };

export type DocumentedAuth = {
  iss: string;
  /** Present only when the vendor's sandbox page publishes the full URL. Otherwise discovery is used. */
  authorize?: string;
  token?: string;
  /** What the vendor's sandbox page says to request when the registration does not say. */
  scopeHint: string;
};

export type EhrProfile = {
  id: VendorId;
  label: string;
  /** Shown on the launch and reconcile pages when writes are not ordinary FHIR writes. */
  uiNote?: string;
  /** Host is equal to this or a subdomain of it. */
  hostSuffixes: string[];
  sandboxes: SandboxHost[];
  /** FHIR base patterns, for the vendor doc and tests. Not used as a URL allowlist. */
  baseUrlPatterns: string[];
  launches: ("ehr" | "standalone")[];
  /** SMART discovery MediSync actually performs. Documented auth is a fallback the owner can compare. */
  discovery: "well-known";
  documentedAuth?: DocumentedAuth;
  authNotes: string[];
  resources: Record<string, ResourceRules>;
  defaultWrite: ResourceRules;
  /** Package and create body. Epic, Oracle, and generic stay on retarget(). */
  shapeCreate(resource: Json, patientRef: string, keepId?: string, chart?: ChartContext): Json;
  /** PUT body after a fresh GET. Oracle allergy updates use the chart as the base. */
  shapeUpdate(current: Json, incoming: Json): Json;
};

const capability: WriteMode = { kind: "capability" };
const bothCapability: ResourceRules = { create: capability, update: capability };

const veradigmReason =
  "Veradigm's FHIR API is read-only for TouchWorks, Professional EHR, and Sunrise. This line stays in the export package.";
const veradigmUnsupported: WriteMode = { kind: "unsupported", reason: veradigmReason };

const ecwNoUpdate = (type: string): WriteMode => ({
  kind: "unsupported",
  reason: `eClinicalWorks does not publish an update API for ${type}. This line stays in the export package.`,
});

const ecwContract = (type: string, required: string[], systems: readonly string[]): WriteMode => ({
  kind: "contract",
  required,
  systems,
  reason:
    `eClinicalWorks documents ${type} create only under a signed write contract, and this server's ` +
    "CapabilityStatement does not declare it. This line stays in the export package.",
});

const PROBLEM_SYSTEMS = [SYSTEM.SNOMED, SYSTEM.ICD10CM] as const;
const ALLERGY_SYSTEMS = [SYSTEM.SNOMED] as const;
const MED_SYSTEMS = [SYSTEM.RXNORM] as const;
const LAB_SYSTEMS = [SYSTEM.LOINC] as const;
const IMM_SYSTEMS = [SYSTEM.CVX, SYSTEM.SNOMED] as const;

function translatedCreate(systems: readonly string[]) {
  return (resource: Json, patientRef: string, keepId?: string, chart?: ChartContext) =>
    translateResource(resource, systemsFor(resource, systems), patientRef, keepId, chart).resource;
}

function systemsFor(resource: Json, fallback: readonly string[]): readonly string[] {
  const type = resource.resourceType;
  if (type === "Condition") return PROBLEM_SYSTEMS;
  if (type === "AllergyIntolerance") return ALLERGY_SYSTEMS;
  if (type === "MedicationRequest" || type === "MedicationStatement") return MED_SYSTEMS;
  if (type === "Observation") return LAB_SYSTEMS;
  if (type === "Immunization") return IMM_SYSTEMS;
  return fallback;
}

function translatedUpdate(current: Json, incoming: Json, systems: readonly string[]): Json {
  const merged = mergeUpdate(current, incoming);
  const stripped = stripExtensions(merged).value as Json;
  const type = typeof stripped.resourceType === "string" ? stripped.resourceType : "";
  return filterClinicalCodes(stripped, systemsFor({ resourceType: type }, systems));
}

const passthroughCreate = (resource: Json, patientRef: string, keepId?: string, chart?: ChartContext) =>
  retarget(resource, patientRef, keepId, chart);

export const EPIC: EhrProfile = {
  id: "epic",
  label: "Epic",
  hostSuffixes: ["epic.com"],
  sandboxes: [{ host: "fhir.epic.com", source: "epic-sandbox", label: "Epic sandbox" }],
  baseUrlPatterns: ["https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4"],
  launches: ["ehr", "standalone"],
  discovery: "well-known",
  documentedAuth: {
    iss: "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4",
    scopeHint: "launch openid fhirUser patient/<Type>.read",
  },
  authNotes: [
    "Public client, PKCE S256. Non-production apps accept http://localhost redirect URIs.",
    "Writes follow the sandbox CapabilityStatement. A non-numeric SNOMED code is moved to text.",
    "If-Match uses meta.versionId. Foreign references other than Patient become display text.",
  ],
  resources: {},
  defaultWrite: bothCapability,
  shapeCreate: passthroughCreate,
  shapeUpdate: mergeUpdate,
};

export const ORACLE: EhrProfile = {
  id: "oracle",
  label: "Oracle Health",
  hostSuffixes: ["cerner.com"],
  sandboxes: [
    { host: "fhir-ehr-code.cerner.com", source: "oracle-sandbox", label: "Oracle Health sandbox" },
    { host: "fhir-open.cerner.com", source: "oracle-sandbox", label: "Oracle Health sandbox" },
  ],
  baseUrlPatterns: [
    "https://fhir-ehr-code.cerner.com/r4/{tenant}",
    "https://fhir-open.cerner.com/r4/{tenant}",
  ],
  launches: ["ehr", "standalone"],
  discovery: "well-known",
  authNotes: [
    "Provider apps on the code console grant user/<Type>.crus, not patient/<Type>.read.",
    "AllergyIntolerance update is a field allow-list: SNOMED only, notes without an author, one category.",
    "If-Match uses meta.versionId. The gateway ETag is a hash and is rejected with HTTP 400.",
  ],
  resources: {},
  defaultWrite: bothCapability,
  shapeCreate: passthroughCreate,
  shapeUpdate: (current, incoming) =>
    current.resourceType === "AllergyIntolerance" || incoming.resourceType === "AllergyIntolerance"
      ? oracleAllergyUpdate(current, incoming)
      : mergeUpdate(current, incoming),
};

const ECW_UI =
  "eClinicalWorks does not advertise clinical writes on this server. Condition, allergy, medication, and vital-sign creates need a signed contract and are not in the CapabilityStatement, so those lines stay in the export package. Updates of problems, allergies, and medication orders are not a published API.";

export const ECW: EhrProfile = {
  id: "ecw",
  label: "eClinicalWorks",
  uiNote: ECW_UI,
  hostSuffixes: ["eclinicalworks.com", "healow.com", "ecwcloud.com"],
  sandboxes: [
    { host: "fhir4.healow.com", source: "ecw-sandbox", label: "eClinicalWorks healow sandbox" },
    { host: "fhir4.eclinicalworks.com", source: "ecw-sandbox", label: "eClinicalWorks" },
  ],
  baseUrlPatterns: [
    "https://fhir4.eclinicalworks.com/fhir/r4/{practiceCode}",
    "https://fhir4.healow.com/fhir/r4/{practiceCode}",
  ],
  launches: ["ehr", "standalone"],
  discovery: "well-known",
  documentedAuth: {
    iss: "https://fhir4.healow.com/fhir/r4/JAFJCD",
    scopeHint: "launch openid fhirUser patient/<Type>.read",
  },
  authNotes: [
    "Provider apps use fhir4.eclinicalworks.com. Patient apps use fhir4.healow.com. The same practice code on the wrong host fails at authorize.",
    "EHR launch does not accept a localhost redirect. Register a public HTTPS callback.",
    "Scopes must be a subset of the registration. Observation search requires a category; the launch read does not query Observation.",
    "The certified CapabilityStatement declares QuestionnaireResponse create and no clinical writes. Clinical creates are contracted (interop@eclinicalworks.com) and are sent only when that statement declares them or EHR_CONTRACTED_WRITES=1.",
    "Published rate guidance is 25 calls per minute per base URL, including authorize and token. A 429 blocks the app for the rest of that minute.",
  ],
  resources: {
    Condition: {
      create: ecwContract(
        "Condition",
        ["clinicalStatus", "category", "code", "subject"],
        PROBLEM_SYSTEMS,
      ),
      update: ecwNoUpdate("Condition"),
    },
    AllergyIntolerance: {
      create: ecwContract(
        "AllergyIntolerance",
        ["clinicalStatus", "code", "patient"],
        ALLERGY_SYSTEMS,
      ),
      update: ecwNoUpdate("AllergyIntolerance"),
    },
    MedicationRequest: {
      create: ecwContract(
        "MedicationRequest",
        ["status", "intent", "medication", "subject"],
        MED_SYSTEMS,
      ),
      update: ecwNoUpdate("MedicationRequest"),
    },
    MedicationStatement: {
      create: ecwContract("MedicationStatement", ["status", "medication", "subject"], MED_SYSTEMS),
      update: ecwNoUpdate("MedicationStatement"),
    },
    Observation: {
      create: ecwContract("Observation", ["status", "category", "code", "subject"], LAB_SYSTEMS),
      update: ecwNoUpdate("Observation"),
    },
    Immunization: {
      create: ecwContract(
        "Immunization",
        ["status", "vaccineCode", "patient", "occurrence"],
        IMM_SYSTEMS,
      ),
      update: {
        kind: "contract",
        required: ["status", "vaccineCode", "patient"],
        systems: IMM_SYSTEMS,
        reason:
          "eClinicalWorks documents Immunization update only under a signed write contract (12.0.3.04009405 or later), " +
          "and this server's CapabilityStatement does not declare it. This line stays in the export package.",
      },
    },
  },
  defaultWrite: bothCapability,
  shapeCreate: translatedCreate(CANONICAL_SYSTEMS),
  shapeUpdate: (current, incoming) => translatedUpdate(current, incoming, CANONICAL_SYSTEMS),
};

const VERADIGM_UI =
  "Veradigm FHIR (TouchWorks, Professional EHR, and Sunrise) is read-only. Accepted lines are not written back; they stay in the export package. Veradigm documents writes on the Unity API, which this flow does not call.";

export const VERADIGM: EhrProfile = {
  id: "veradigm",
  label: "Veradigm",
  uiNote: VERADIGM_UI,
  hostSuffixes: ["allscripts.com", "veradigm.com"],
  sandboxes: [
    {
      host: "tw181unityfhir.open.allscripts.com",
      source: "veradigm-sandbox",
      label: "Veradigm TouchWorks sandbox",
    },
    {
      host: "tw181unityfhir.intranet.open.allscripts.com",
      source: "veradigm-sandbox",
      label: "Veradigm TouchWorks sandbox",
    },
    {
      host: "fhir.fhirpoint.open.allscripts.com",
      source: "veradigm-sandbox",
      label: "Veradigm Professional EHR sandbox",
    },
    {
      host: "scmfhirconnect.open.allscripts.com",
      source: "veradigm-sandbox",
      label: "Veradigm Sunrise sandbox",
    },
  ],
  baseUrlPatterns: [
    "https://tw181unityfhir.intranet.open.allscripts.com/R4/fhir-veradigmtwr4",
    "https://fhir.fhirpoint.open.allscripts.com/fhirroute/fhir/{tenant}",
    "https://scmfhirconnect.open.allscripts.com:4438/R4/fhir-VeradigmSCMR4",
  ],
  launches: ["ehr", "standalone"],
  discovery: "well-known",
  documentedAuth: {
    iss: "https://tw181unityfhir.intranet.open.allscripts.com/R4/fhir-veradigmtwr4",
    authorize:
      "https://tw181unityfhir.open.allscripts.com/authorizationV2-veradigmtwr4/connect/authorize",
    token: "https://tw181unityfhir.open.allscripts.com/authorizationV2-veradigmtwr4/connect/token",
    scopeHint: "launch openid fhirUser user/*.read",
  },
  authNotes: [
    "Provider scopes are user/<Type>.read. Do not mix patient/ and user/ scopes on one app.",
    "TouchWorks R4 authorize and token are on a different host from the FHIR base. Discovery is still {iss}/.well-known/smart-configuration.",
    "The FHIR API does not accept POST, PUT, or DELETE. Writes belong to the Unity API and are not sent.",
    "Provider sandbox passwords are not published. Email VeradigmConnect@veradigm.com after the app is registered.",
  ],
  resources: {},
  defaultWrite: { create: veradigmUnsupported, update: veradigmUnsupported },
  shapeCreate: translatedCreate(CANONICAL_SYSTEMS),
  shapeUpdate: (current, incoming) => translatedUpdate(current, incoming, CANONICAL_SYSTEMS),
};

export const GENERIC: EhrProfile = {
  id: "generic",
  label: "FHIR server",
  hostSuffixes: [],
  sandboxes: [],
  baseUrlPatterns: [],
  launches: ["ehr", "standalone"],
  discovery: "well-known",
  authNotes: [
    "Writes follow the CapabilityStatement. Bodies use the same retarget and merge as Epic.",
  ],
  resources: {},
  defaultWrite: bothCapability,
  shapeCreate: passthroughCreate,
  shapeUpdate: mergeUpdate,
};

export const PROFILES: readonly EhrProfile[] = [EPIC, ORACLE, ECW, VERADIGM];

export function writeRule(
  profile: EhrProfile,
  resourceType: string,
  interaction: WriteInteraction,
): WriteMode {
  return profile.resources[resourceType]?.[interaction] ?? profile.defaultWrite[interaction];
}

export function profileForHost(hostname: string): EhrProfile {
  const host = hostname.toLowerCase();
  for (const profile of PROFILES) {
    if (profile.hostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`)))
      return profile;
  }
  return GENERIC;
}

export function profileForIss(iss: string): EhrProfile {
  return profileForHost(new URL(iss).hostname);
}

export function sandboxMeta(hostname: string): SandboxHost | null {
  for (const profile of PROFILES) {
    const hit = profile.sandboxes.find((row) => row.host === hostname);
    if (hit) return hit;
  }
  return null;
}

export function contractedWritesEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = env.EHR_CONTRACTED_WRITES?.trim().toLowerCase();
  return value === "1" || value === "true";
}
