/**
 * Jest setup file
 * Runs before all tests
 */

import dotenv from 'dotenv';

// Load test environment variables
dotenv.config({ path: '.env.test' });

// Set NODE_ENV to test
process.env.NODE_ENV = 'test';
// Page OCR (pdf raster + tesseract) is slow — off by default in unit tests.
// Integrity suites that need it set DOCINT_PAGE_OCR=1 explicitly.
if (process.env.DOCINT_PAGE_OCR == null) {
  process.env.DOCINT_PAGE_OCR = '0';
}

// Suppress console output during tests (optional)
// global.console = {
//   ...console,
//   log: jest.fn(),
//   debug: jest.fn(),
//   info: jest.fn(),
//   warn: jest.fn(),
// };
