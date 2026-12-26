'use client';

import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/Button';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Download, FileJson, FileSpreadsheet } from 'lucide-react';
import { exportNotice, type DownloadResult } from '@/lib/download';
import { errorWithWait } from '@/lib/utils/format-wait';
import { cutNotice } from '@/lib/analytics-retention';
import { HistoryCut } from './HistoryReach';
import type { DateRange } from '@/types/analytics';
import { format as formatDate } from 'date-fns';
import { toast } from 'sonner';

type ExportFormat = 'csv' | 'json';

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  dateRange: DateRange;
  /** Fetches and saves the file: the clicks of what the page around the dialog shows */
  download: (format: ExportFormat, range: DateRange) => Promise<DownloadResult>;
}

const EXPORT_FORMATS = [
  { value: 'csv', label: 'CSV', icon: FileSpreadsheet },
  { value: 'json', label: 'JSON', icon: FileJson },
] as const;

export default function ExportDialog({ open, onClose, dateRange, download }: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async () => {
    setIsExporting(true);

    try {
      const result = await download(format, dateRange);
      const notice = exportNotice(result, 'clicks');
      // The file starts where the history of the plan starts, later than the range
      const cut = result.retention?.limited ? cutNotice(result.retention) : null;
      if (notice.complete && !cut) toast.success(notice.message);
      else {
        const message = cut ? `${notice.message.replace(/\.$/, '')}. ${cut}` : notice.message;
        toast.warning(message, { duration: Infinity });
      }
      onClose();
    } catch (error) {
      toast.error(errorWithWait(error, 'Failed to export analytics. Please try again.'));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Export Analytics</DialogTitle>
          <DialogDescription>
            Export your analytics data for {formatDate(dateRange.start, 'MMM dd, yyyy')} to{' '}
            {formatDate(dateRange.end, 'MMM dd, yyyy')}
          </DialogDescription>
        </DialogHeader>

        <HistoryCut start={dateRange.start} />

        <div className="space-y-6 py-4">
          {/* Export Format */}
          <div className="space-y-3">
            <Label id="analytics-export-format">Export Format</Label>
            <RadioGroup aria-labelledby="analytics-export-format" value={format} onValueChange={(value: ExportFormat) => setFormat(value)}>
              {EXPORT_FORMATS.map((fmt) => (
                <div key={fmt.value} className="flex items-center space-x-2">
                  <RadioGroupItem value={fmt.value} id={fmt.value} />
                  <Label htmlFor={fmt.value} className="flex items-center gap-2 cursor-pointer">
                    <fmt.icon className="h-4 w-4" />
                    {fmt.label}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </div>

        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isExporting}>
            Cancel
          </Button>
          <Button onClick={handleExport} disabled={isExporting}>
            <Download className="h-4 w-4 mr-2" />
            {isExporting ? 'Exporting...' : 'Export'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
