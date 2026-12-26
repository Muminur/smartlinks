import { Alert } from '@/components/ui/Alert';
import { PlansLink } from '@/components/billing/PlanRefusalNotice';
import { summariseImport, type ImportReport, type ImportRow } from '@/lib/import-links';

const LABELS: Record<ImportRow['status'], string> = {
  created: 'Imported',
  duplicate: 'Already existed',
  failed: 'Failed',
  'not-sent': 'Not sent',
};

/** One line per row of the file. Everything from it or the server is plain text. */
export function ImportResults({ report }: { report: ImportReport }) {
  const complete = report.failed === 0 && report.notSent === 0;

  return (
    <div className="space-y-2">
      <Alert variant={complete ? 'success' : 'error'}>
        <p className="font-medium">{summariseImport(report)}</p>
        {report.stopped && <p className="mt-1 text-sm">Import stopped: {report.stopped}</p>}
        {report.stoppedByPlan && <PlansLink className="mt-2 inline-block" />}
      </Alert>
      <ul aria-label="Import results" className="max-h-60 overflow-y-auto rounded-lg border text-sm">
        {report.rows.map((row) => (
          <li key={row.row} className="border-b px-3 py-2 last:border-b-0">
            <span className="font-medium">
              Row {row.row}: {LABELS[row.status]}
            </span>
            <span className="block break-all text-muted-foreground">
              {row.shortUrl ? `${row.url} → ${row.shortUrl}` : row.url}
            </span>
            {row.message && <span className="block text-destructive">{row.message}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
