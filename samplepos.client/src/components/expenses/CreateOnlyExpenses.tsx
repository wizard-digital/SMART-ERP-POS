import { useState } from 'react';
import { toast } from 'sonner';
import type { Expense } from '@shared/types/expense';
import { Button } from '@/components/ui/button';
import { useSubmitExpense } from '../../hooks/useExpenses';
import { getErrorMessage } from '../../utils/api';
import { CreateExpenseForm } from './CreateExpenseForm';

/** Expenses screen for users who may create vouchers but not view the expense list. */
export function CreateOnlyExpenses() {
  const [draft, setDraft] = useState<Expense | null>(null);
  const [formKey, setFormKey] = useState(0);
  const submit = useSubmitExpense();

  const startAnother = () => {
    setDraft(null);
    setFormKey((k) => k + 1);
  };

  const submitDraft = async () => {
    if (!draft || submit.isPending) return;
    try {
      await submit.mutateAsync(draft.id);
      toast.success(`Expense ${draft.expenseNumber} submitted for approval`);
      startAnother();
    } catch (err) {
      toast.error('Failed to submit expense', { description: getErrorMessage(err) });
    }
  };

  return (
    <div className="p-4 lg:p-6" data-expenses-mode="create-only">
      <h1 className="mb-4 text-2xl font-bold text-gray-900">Create New Expense</h1>
      {draft ? (
        <div className="mx-auto max-w-3xl rounded-lg border border-green-200 bg-green-50 p-4">
          <p className="font-medium text-green-900">Expense {draft.expenseNumber} was saved as a draft.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" onClick={() => void submitDraft()} disabled={submit.isPending}>
              {submit.isPending ? 'Submitting…' : 'Submit for approval'}
            </Button>
            <Button type="button" variant="outline" onClick={startAnother} disabled={submit.isPending}>
              Create another
            </Button>
          </div>
        </div>
      ) : (
        <div className="mx-auto max-w-3xl px-6">
          <CreateExpenseForm
            key={formKey}
            onSuccess={(expense) => {
              if (expense?.id && expense.status === 'DRAFT') setDraft(expense);
              else startAnother();
            }}
          />
        </div>
      )}
    </div>
  );
}
