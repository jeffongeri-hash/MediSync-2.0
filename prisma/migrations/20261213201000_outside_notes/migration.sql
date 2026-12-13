-- Scanned outside notes filed back to the launching EHR. Bytes and text are sealed in the app.
CREATE TABLE "outside_notes" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "patient_id" UUID NOT NULL,
    "filename" TEXT NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "pdf_enc" TEXT NOT NULL,
    "extract_enc" TEXT NOT NULL,
    "note_enc" TEXT NOT NULL,
    "pages" JSONB NOT NULL,
    "note_type" TEXT NOT NULL,
    "encounter_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "file_result" JSONB,

    CONSTRAINT "outside_notes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "outside_notes_patient_id_created_at_idx" ON "outside_notes"("patient_id", "created_at");

ALTER TABLE "outside_notes" ADD CONSTRAINT "outside_notes_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
