-- Attachment bytes for notes and documents. The canonical JSON stores a urn pointer, not the bytes.
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "source_record_id" UUID NOT NULL,
    "canonical_resource_id" UUID,
    "content_type" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "bytes" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "attachments_patient_id_idx" ON "attachments"("patient_id");
CREATE INDEX "attachments_canonical_resource_id_idx" ON "attachments"("canonical_resource_id");

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_source_record_id_fkey" FOREIGN KEY ("source_record_id") REFERENCES "source_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_canonical_resource_id_fkey" FOREIGN KEY ("canonical_resource_id") REFERENCES "canonical_resources"("id") ON DELETE SET NULL ON UPDATE CASCADE;
