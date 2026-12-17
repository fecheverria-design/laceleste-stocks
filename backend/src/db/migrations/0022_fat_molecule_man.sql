CREATE TABLE "consumo_alerta_revisiones" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"fecha" date NOT NULL,
	"area_dep_3c" integer NOT NULL,
	"producto_3c" varchar(32) NOT NULL,
	"nota" text,
	"usuario_id" integer NOT NULL,
	"revisado_en" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "consumo_alerta_revisiones" ADD CONSTRAINT "consumo_alerta_revisiones_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_consumo_alerta_revision" ON "consumo_alerta_revisiones" USING btree ("fecha","area_dep_3c","producto_3c");--> statement-breakpoint
CREATE INDEX "idx_consumo_alerta_revision_fecha" ON "consumo_alerta_revisiones" USING btree ("fecha");