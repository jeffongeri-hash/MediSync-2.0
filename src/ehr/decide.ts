// Whether an accepted line is a FHIR write or stays in the export package. Capability mode matches the
// previous writeback reasons exactly. A vendor "unsupported" rule wins over the CapabilityStatement.
import { writeRule, type EhrProfile, type WriteInteraction, type WriteMode } from "@/ehr/profile";
import type { ChartContext, Json } from "@/ehr/shape";
import { translateResource } from "@/ehr/translate";
import { supports, type CapabilitySummary } from "@/smart/capability";

export type WritePath = {
  path: "fhir" | "export-package";
  reason: string;
  resource: Json | null;
};

function conceptOk(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const concept = value as Json;
  if (typeof concept.text === "string" && concept.text.trim()) return true;
  return (
    Array.isArray(concept.coding) &&
    concept.coding.some((row) => {
      return (
        typeof row === "object" &&
        row !== null &&
        typeof (row as Json).code === "string" &&
        (row as Json).code !== ""
      );
    })
  );
}

function hasReference(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && typeof (value as Json).reference === "string"
  );
}

function fieldPresent(resource: Json, name: string): boolean {
  if (name === "medication")
    return (
      conceptOk(resource.medicationCodeableConcept) || hasReference(resource.medicationReference)
    );
  if (name === "occurrence") {
    return (
      typeof resource.occurrenceDateTime === "string" ||
      typeof resource.occurrenceString === "string"
    );
  }
  if (name === "subject" || name === "patient") return hasReference(resource[name]);
  if (name === "code" || name === "vaccineCode") return conceptOk(resource[name]);
  if (name === "category") return Array.isArray(resource.category) && resource.category.length > 0;
  if (name === "clinicalStatus" || name === "status" || name === "intent") {
    if (name === "clinicalStatus") return conceptOk(resource.clinicalStatus);
    return typeof resource[name] === "string" && resource[name] !== "";
  }
  return resource[name] != null;
}

function missingFields(resource: Json, required: string[]): string[] {
  return required.filter((name) => !fieldPresent(resource, name));
}

function capabilityPath(
  capability: CapabilitySummary | null,
  resourceType: string,
  interaction: WriteInteraction,
  shaped: Json,
): WritePath {
  const allowed = supports(capability, resourceType, interaction);
  if (allowed)
    return {
      path: "fhir",
      reason: `server declares ${interaction} for ${resourceType}`,
      resource: shaped,
    };
  return {
    path: "export-package",
    reason: capability
      ? `server does not declare ${interaction} for ${resourceType}`
      : "server CapabilityStatement not available",
    resource: null,
  };
}

function contractPath(
  mode: Extract<WriteMode, { kind: "contract" }>,
  profile: EhrProfile,
  capability: CapabilitySummary | null,
  resourceType: string,
  interaction: WriteInteraction,
  shaped: Json,
  allowContractedWrites: boolean,
): WritePath {
  const missing = missingFields(shaped, mode.required);
  if (missing.length) {
    return {
      path: "export-package",
      reason: `${profile.label} ${resourceType} ${interaction} needs ${missing.join(", ")}. This line stays in the export package.`,
      resource: null,
    };
  }
  if (supports(capability, resourceType, interaction)) {
    return {
      path: "fhir",
      reason: `server declares ${interaction} for ${resourceType}`,
      resource: shaped,
    };
  }
  if (allowContractedWrites) {
    return {
      path: "fhir",
      reason:
        `${profile.label} contracted ${interaction} for ${resourceType} is not in the CapabilityStatement. ` +
        "EHR_CONTRACTED_WRITES is on, so MediSync will send it.",
      resource: shaped,
    };
  }
  return { path: "export-package", reason: mode.reason, resource: null };
}

export function decideWrite(input: {
  profile: EhrProfile;
  capability: CapabilitySummary | null;
  resourceType: string;
  interaction: WriteInteraction;
  resource: Json;
  patientRef: string;
  keepId?: string;
  allowContractedWrites?: boolean;
  chart?: ChartContext;
}): WritePath {
  const mode = writeRule(input.profile, input.resourceType, input.interaction);
  const shaped =
    mode.kind === "contract"
      ? translateResource(input.resource, mode.systems, input.patientRef, input.keepId, input.chart).resource
      : input.profile.shapeCreate(input.resource, input.patientRef, input.keepId, input.chart);
  if (mode.kind === "unsupported")
    return { path: "export-package", reason: mode.reason, resource: null };
  if (mode.kind === "capability")
    return capabilityPath(input.capability, input.resourceType, input.interaction, shaped);
  return contractPath(
    mode,
    input.profile,
    input.capability,
    input.resourceType,
    input.interaction,
    shaped,
    input.allowContractedWrites === true,
  );
}
