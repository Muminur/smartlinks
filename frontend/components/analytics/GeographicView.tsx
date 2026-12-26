'use client';

import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Globe2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { WorldMap, mapPosition, type MapCountry } from '@/components/dashboard/widgets/WorldMap';
import { getGeographicAnalytics } from '@/lib/api/analytics';
import { countryName } from '@/lib/utils/country-name';
import { errorWithWait } from '@/lib/utils/format-wait';
import type { DateRange } from '@/types/analytics';

interface GeographicViewProps {
  /** A link's ID, or "all" for every link of the account */
  linkId: string;
  dateRange: DateRange;
}

interface PlaceRow {
  key: string;
  name: string;
  /** Where the place is, shown under its name */
  detail?: string;
  clicks: number;
  percentage: number;
}

/** Countries listed before "Show all" is used */
const COLLAPSED_COUNTRIES = 10;

const count = (clicks: number) =>
  `${clicks.toLocaleString('en-US')} ${clicks === 1 ? 'click' : 'clicks'}`;

const share = (percentage: number) => `${percentage.toFixed(1)}%`;

const numberCell = 'px-3 py-2 text-right tabular-nums';

function PlaceTable({
  id,
  label,
  placeHeading,
  rows,
}: {
  id?: string;
  label: string;
  placeHeading: string;
  rows: PlaceRow[];
}) {
  return (
    <Table id={id} aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="h-10 px-3">
            {placeHeading}
          </TableHead>
          <TableHead scope="col" className="h-10 px-3 text-right">
            Clicks
          </TableHead>
          <TableHead scope="col" className="h-10 px-3 text-right">
            Share
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableHead scope="row" className="h-auto px-3 py-2 font-medium text-foreground">
              <span className="block break-words">{row.name}</span>
              {row.detail && (
                <span className="block text-xs font-normal text-muted-foreground">
                  {row.detail}
                </span>
              )}
            </TableHead>
            <TableCell className={numberCell}>{row.clicks.toLocaleString('en-US')}</TableCell>
            <TableCell className={`${numberCell} text-muted-foreground`}>
              {share(row.percentage)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PlaceCard({ title, placeHeading, rows }: { title: string; placeHeading: string; rows: PlaceRow[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <PlaceTable label={title} placeHeading={placeHeading} rows={rows} />
      </CardContent>
    </Card>
  );
}

/** Clicks by country, region and city, for one link or for the whole account */
export default function GeographicView({ linkId, dateRange }: GeographicViewProps) {
  const [showAll, setShowAll] = useState(false);
  const countryTableId = useId();

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['analytics-geographic', linkId, dateRange],
    queryFn: () => getGeographicAnalytics(linkId, dateRange),
  });

  const countries = useMemo<MapCountry[]>(
    () =>
      data?.clicksByCountry.map((row) => {
        const code = row.countryCode ?? row.country;
        return {
          code,
          name: countryName(code),
          clicks: row.clicks,
          percentage: row.percentage,
          latitude: row.coordinates?.latitude,
          longitude: row.coordinates?.longitude,
        };
      }) ?? [],
    [data]
  );

  if (error) {
    // 422: the account has more links than the server analyses together
    const isTooManyLinks = (error as { status?: number }).status === 422 && linkId === 'all';
    return (
      <Card>
        <CardContent className="space-y-4 p-6">
          <p role="alert" className="text-sm text-red-500">
            {errorWithWait(error, 'Failed to load geographic data')}
            {isTooManyLinks && '. Choose a single link above to see its countries.'}
          </p>
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            Try again
          </Button>
        </CardContent>
      </Card>
    );
  }

  const allLinks = linkId === 'all';
  const totalClicks = data?.totalClicks ?? 0;
  const located = countries.reduce((sum, country) => sum + country.clicks, 0);
  const unlocated = Math.max(0, totalClicks - located);
  const notOnMap = countries.filter((country) => !mapPosition(country)).map(({ name }) => name);

  const countryRows: PlaceRow[] = countries.map(({ code, name, clicks, percentage }) => ({
    key: code,
    name,
    clicks,
    percentage,
  }));
  const regionRows: PlaceRow[] = (data?.clicksByRegion ?? []).map((row) => ({
    key: `${row.country}/${row.region}`,
    name: row.region,
    detail: row.country ? countryName(row.country) : undefined,
    clicks: row.clicks,
    percentage: row.percentage,
  }));
  const cityRows: PlaceRow[] = (data?.clicksByCity ?? []).map((row) => ({
    key: `${row.country}/${row.region}/${row.city}`,
    name: row.city,
    detail:
      [row.region, row.country && countryName(row.country)].filter(Boolean).join(', ') ||
      undefined,
    clicks: row.clicks,
    percentage: row.percentage,
  }));

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Globe2 aria-hidden="true" className="h-5 w-5 text-muted-foreground" />
            <CardTitle>Clicks by country</CardTitle>
          </div>
          {countries.length > 0 && (
            <CardDescription>
              {count(totalClicks)} from {countries.length}{' '}
              {countries.length === 1 ? 'country' : 'countries'} on{' '}
              {allLinks ? 'all of your links' : 'this link'}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div role="status" aria-label="Loading clicks by country" className="space-y-2">
              <Skeleton className="h-48 w-full" />
              {[...Array(4)].map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : countries.length > 0 ? (
            <div className="grid gap-6 lg:grid-cols-5">
              <div className="min-w-0 lg:col-span-3">
                <WorldMap data={countries} />
                {notOnMap.length > 0 && (
                  <p className="mt-3 text-center text-xs text-muted-foreground">
                    Not drawn on the map: {notOnMap.join(', ')}.
                  </p>
                )}
              </div>

              <div className="min-w-0 lg:col-span-2">
                <PlaceTable
                  id={countryTableId}
                  label="Clicks by country"
                  placeHeading="Country"
                  rows={showAll ? countryRows : countryRows.slice(0, COLLAPSED_COUNTRIES)}
                />
                {countryRows.length > COLLAPSED_COUNTRIES && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2"
                    aria-expanded={showAll}
                    aria-controls={countryTableId}
                    onClick={() => setShowAll(!showAll)}
                  >
                    {showAll
                      ? `Show the top ${COLLAPSED_COUNTRIES} only`
                      : `Show all ${countryRows.length} countries`}
                  </Button>
                )}
                {unlocated > 0 && (
                  <p className="mt-3 px-3 text-sm text-muted-foreground">
                    {count(unlocated)} ({share((unlocated / totalClicks) * 100)}){' '}
                    {unlocated === 1 ? 'has' : 'have'} no known location.
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center px-4 py-10 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent">
                <Globe2 aria-hidden="true" className="h-7 w-7 text-primary" />
              </div>
              {totalClicks === 0 ? (
                <>
                  <p className="font-semibold text-foreground">No clicks in this period</p>
                  <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                    Countries appear here once {allLinks ? 'your links are' : 'this link is'}{' '}
                    clicked. A longer date range may show earlier clicks.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold text-foreground">No known locations</p>
                  <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                    {totalClicks === 1
                      ? 'The only click in this period could not be located.'
                      : `None of the ${totalClicks.toLocaleString('en-US')} clicks in this period could be located.`}
                  </p>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {(regionRows.length > 0 || cityRows.length > 0) && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {regionRows.length > 0 && (
            <PlaceCard title="Top regions" placeHeading="Region" rows={regionRows} />
          )}
          {cityRows.length > 0 && (
            <PlaceCard title="Top cities" placeHeading="City" rows={cityRows} />
          )}
        </div>
      )}
    </div>
  );
}
