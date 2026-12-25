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
import { exportAnalytics } from '@/lib/api/analytics';
import { exportNotice } from '@/lib/download';
import { errorWithWait } from '@/lib/utils/format-wait';
import type { DateRange } from '@/types/analytics';
import { format as formatDate } from 'date-fns';
import { toast } from 'sonner';

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  linkId: string;
  dateRange: DateRange;
}

const EXPORT_FORMATS = [
  { value: 'csv', label: 'CSV', icon: FileSpreadsheet },
  { value: 'json', label: 'JSON', icon: FileJson },
] as const;

export default function ExportDialog({ open, onClose, linkId, dateRange }: ExportDialogProps) {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async () => {
    setIsExporting(true);

    try {
      const notice = exportNotice(await exportAnalytics(linkId, format, dateRange), 'clicks');
      if (notice.complete) toast.success(notice.message);
      else toast.warning(notice.message, { duration: Infinity });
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

        <div className="space-y-6 py-4">
          {/* Export Format */}
          <div className="space-y-3">
            <Label id="analytics-export-format">Export Format</Label>
            <RadioGroup aria-labelledby="analytics-export-format" value={format} onValueChange={(value: 'csv' | 'json') => setFormat(value)}>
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
