/**
 * Deep-link compatibility — Sales Departments lives in Settings tabs.
 * /settings/sales-departments → /settings?tab=sales-departments
 */

import { Navigate } from 'react-router-dom';

export default function SalesDepartmentsPage() {
  return <Navigate to="/settings?tab=sales-departments" replace />;
}
