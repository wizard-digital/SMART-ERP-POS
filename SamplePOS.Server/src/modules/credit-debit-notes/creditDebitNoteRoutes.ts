/**
 * Credit/Debit Note Routes
 * 
 * Routes for customer and supplier credit/debit note operations.
 */

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { CUSTOMER_INVOICE_READ_PERMISSIONS, SUPPLIER_PAYMENT_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import { creditDebitNoteController, supplierCreditDebitNoteController } from './creditDebitNoteController.js';

export const creditDebitNoteRoutes = Router();

// ============================================================
// CUSTOMER CREDIT/DEBIT NOTES (/api/credit-debit-notes/customer/...)
// ============================================================

// List customer notes
creditDebitNoteRoutes.get(
    '/customer',
    authenticate,
    requireAnyPermission([...CUSTOMER_INVOICE_READ_PERMISSIONS]),
    creditDebitNoteController.listNotes,
);

// Get all notes linked to a specific invoice (must come before /:id)
creditDebitNoteRoutes.get(
    '/customer/invoice/:id',
    authenticate,
    requireAnyPermission([...CUSTOMER_INVOICE_READ_PERMISSIONS]),
    creditDebitNoteController.getNotesForInvoice,
);

// Get single customer note
creditDebitNoteRoutes.get(
    '/customer/:id',
    authenticate,
    requireAnyPermission([...CUSTOMER_INVOICE_READ_PERMISSIONS]),
    creditDebitNoteController.getNoteById,
);

// Create customer credit note
creditDebitNoteRoutes.post(
    '/customer/credit-note',
    authenticate,
    requirePermission('accounting.create'),
    creditDebitNoteController.createCreditNote,
);

// Create customer debit note
creditDebitNoteRoutes.post(
    '/customer/debit-note',
    authenticate,
    requirePermission('accounting.create'),
    creditDebitNoteController.createDebitNote,
);

// Post customer note (DRAFT → POSTED)
creditDebitNoteRoutes.post(
    '/customer/:id/post',
    authenticate,
    requirePermission('accounting.create'),
    creditDebitNoteController.postNote,
);

// Cancel customer note (POSTED → CANCELLED with GL reversal)
creditDebitNoteRoutes.post(
    '/customer/:id/cancel',
    authenticate,
    requirePermission('accounting.create'),
    creditDebitNoteController.cancelNote,
);

// ============================================================
// SUPPLIER CREDIT/DEBIT NOTES (/api/credit-debit-notes/supplier/...)
// ============================================================

// List supplier notes
creditDebitNoteRoutes.get(
    '/supplier',
    authenticate,
    requireAnyPermission([...SUPPLIER_PAYMENT_READ_PERMISSIONS]),
    supplierCreditDebitNoteController.listNotes,
);

// Get all notes linked to a specific supplier invoice (must come before /:id)
creditDebitNoteRoutes.get(
    '/supplier/invoice/:id',
    authenticate,
    requireAnyPermission([...SUPPLIER_PAYMENT_READ_PERMISSIONS]),
    supplierCreditDebitNoteController.getNotesForInvoice,
);

// Get single supplier note
creditDebitNoteRoutes.get(
    '/supplier/:id',
    authenticate,
    requireAnyPermission([...SUPPLIER_PAYMENT_READ_PERMISSIONS]),
    supplierCreditDebitNoteController.getNoteById,
);

// Create supplier credit note
creditDebitNoteRoutes.post(
    '/supplier/credit-note',
    authenticate,
    requirePermission('accounting.create'),
    supplierCreditDebitNoteController.createCreditNote,
);

// Create supplier debit note
creditDebitNoteRoutes.post(
    '/supplier/debit-note',
    authenticate,
    requirePermission('accounting.create'),
    supplierCreditDebitNoteController.createDebitNote,
);

// Post supplier note (DRAFT → POSTED)
creditDebitNoteRoutes.post(
    '/supplier/:id/post',
    authenticate,
    requirePermission('accounting.create'),
    supplierCreditDebitNoteController.postNote,
);

// Cancel supplier note (POSTED → CANCELLED with GL reversal)
creditDebitNoteRoutes.post(
    '/supplier/:id/cancel',
    authenticate,
    requirePermission('accounting.create'),
    supplierCreditDebitNoteController.cancelNote,
);

// Apply a standalone Supplier Credit Note to that supplier's open bills (FIFO).
// Used by the "Apply to Open Bills" button on the SCN row in Supplier Payments.
creditDebitNoteRoutes.post(
    '/supplier/:id/apply',
    authenticate,
    requirePermission('accounting.create'),
    supplierCreditDebitNoteController.applyCreditNote,
);
