import { z } from 'zod';

const supplierIdField = z.string().uuid({ message: 'Choose a supplier from the list' });
const productIdField = z.string().uuid({ message: 'Choose a product from the list' });

export const DocIntelligenceMatchSupplierSchema = z.object({
  supplierId: supplierIdField,
  reason: z.string().max(500).optional(),
});

export const DocIntelligenceMatchLineSchema = z.object({
  sourceLineNumber: z.number().int().positive(),
  localProductId: productIdField,
  purchaseUomId: z.string().uuid({ message: 'Choose a unit of measure' }).optional().nullable(),
  saveMapping: z.boolean().optional().default(false),
  supplierProductCode: z.string().max(100).optional().nullable(),
  approvedDescription: z.string().max(500).optional().nullable(),
  packSize: z.string().max(100).optional().nullable(),
  reason: z.string().max(500).optional(),
});

export const DocIntelligenceSkipLineSchema = z.object({
  sourceLineNumber: z.number().int().positive(),
  reason: z.string().max(500).optional(),
});

export const DocIntelligenceApproveMappingSchema = z.object({
  supplierId: supplierIdField,
  supplierProductCode: z.string().min(1).max(100),
  localProductId: productIdField,
  purchaseUomId: z.string().uuid({ message: 'Choose a unit of measure' }).optional().nullable(),
  approvedDescription: z.string().max(500).optional().nullable(),
  packSize: z.string().max(100).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
});
