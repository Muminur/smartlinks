'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { CalendarIcon } from 'lucide-react';
import { format, subDays, startOfMonth, endOfMonth, startOfDay, endOfDay } from 'date-fns';
import type { DateRange } from '@/types/analytics';
import { cn } from '@/lib/utils';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { HistoryReach } from './HistoryReach';

interface DateRangePickerProps {
  value: DateRange;
  onChange: (range: DateRange) => void;
}

const PRESETS = [
  { label: 'Today', value: 'today' as const, getDates: () => ({ start: startOfDay(new Date()), end: endOfDay(new Date()) }) },
  { label: 'Yesterday', value: 'yesterday' as const, getDates: () => ({ start: startOfDay(subDays(new Date(), 1)), end: endOfDay(subDays(new Date(), 1)) }) },
  { label: 'Last 7 days', value: 'last_7_days' as const, getDates: () => ({ start: subDays(new Date(), 7), end: new Date() }) },
  { label: 'Last 30 days', value: 'last_30_days' as const, getDates: () => ({ start: subDays(new Date(), 30), end: new Date() }) },
  { label: 'This month', value: 'this_month' as const, getDates: () => ({ start: startOfMonth(new Date()), end: endOfMonth(new Date()) }) },
];

export default function DateRangePicker({ value, onChange }: DateRangePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [tempRange, setTempRange] = useState<{ from?: Date; to?: Date }>({
    from: value.start,
    to: value.end,
  });
  const earliest = usePlanHistory()?.earliest;

  // A range never starts before the analytics history of the plan: the server
  // would answer with less than was asked for. The first day of the history
  // begins part way through a local day, so that day counts from that moment.
  const withinHistory = (start: Date) => (earliest && start < earliest ? earliest : start);

  // The calendar starts from the range in use each time it opens: a preset may
  // have replaced it, or an earlier pick may have been abandoned
  const handleOpenChange = (open: boolean) => {
    if (open) setTempRange({ from: value.start, to: value.end });
    setIsOpen(open);
  };

  const handlePresetClick = (preset: typeof PRESETS[0]) => {
    const dates = preset.getDates();
    onChange({
      start: withinHistory(dates.start),
      end: dates.end,
      preset: preset.value,
    });
    setIsOpen(false);
  };

  const handleApply = () => {
    if (tempRange.from && tempRange.to) {
      onChange({
        start: withinHistory(tempRange.from),
        end: tempRange.to,
        preset: 'custom',
      });
      setIsOpen(false);
    }
  };

  const handleCancel = () => {
    setIsOpen(false);
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn(
            'justify-start text-left font-normal',
            !value && 'text-muted-foreground'
          )}
        >
          <CalendarIcon className="mr-2 h-4 w-4" />
          {value.start && value.end ? (
            <>
              {format(value.start, 'MMM dd, yyyy')} - {format(value.end, 'MMM dd, yyyy')}
            </>
          ) : (
            <span>Pick a date range</span>
          )}
        </Button>
      </PopoverTrigger>
      {/* Stacked and scrollable where two months beside the presets do not fit */}
      <PopoverContent className="max-h-[80vh] w-auto max-w-[calc(100vw-2rem)] overflow-auto p-0" align="end">
        <div className="flex flex-col sm:flex-row">
          {/* Presets */}
          <div className="border-b p-4 space-y-1 sm:border-b-0 sm:border-r">
            <p className="text-sm font-medium mb-2">Presets</p>
            {PRESETS.map((preset) => (
              <Button
                key={preset.value}
                variant={value.preset === preset.value ? 'default' : 'ghost'}
                size="sm"
                onClick={() => handlePresetClick(preset)}
                className="w-full justify-start"
              >
                {preset.label}
              </Button>
            ))}
          </div>

          {/* Calendar */}
          <div className="p-4">
            <Calendar
              mode="range"
              selected={tempRange.from && tempRange.to ? tempRange as { from: Date; to: Date } : undefined}
              // The calendar gives days at midnight: the range runs to the end of its last day
              onSelect={(range) =>
                setTempRange(range ? { from: range.from, to: range.to && endOfDay(range.to) } : {})
              }
              numberOfMonths={2}
              defaultMonth={tempRange.from}
              startMonth={earliest}
              endMonth={new Date()}
              disabled={[{ after: new Date() }, ...(earliest ? [{ before: earliest }] : [])]}
            />

            <HistoryReach className="mt-3 max-w-xs sm:max-w-none" />

            <div className="flex gap-2 mt-4 justify-end">
              <Button variant="outline" size="sm" onClick={handleCancel}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleApply}
                disabled={!tempRange.from || !tempRange.to}
              >
                Apply
              </Button>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
