'use client';

import type { Domain } from '@/lib/api/domains';
import { CopyRow, RoutingRecords } from './HttpFileGuide';

/**
 * Instructions for verification by meta tag. What is read and accepted mirrors
 * `verifyMetaTag` in backend/src/services/domain.service.ts.
 */
export function MetaTagGuide({ domain }: { domain: Domain }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Add this tag inside the &lt;head&gt; of the home page of {domain.domain}, then verify the
        domain.
      </p>
      <CopyRow label="Meta tag" value={domain.verificationMetaTag} />
      <CopyRow label="Home page" value={`https://${domain.domain}/`} />
      <ul className="ml-4 list-disc space-y-1 text-sm text-muted-foreground">
        <li>
          The tag must be in the HTML that the server sends. A tag that a script adds in the
          browser is not seen.
        </li>
        <li>
          The home page is read over https, and over http if nothing answers there. It must answer
          with status 200 as an HTML page of at most 1 MB.
        </li>
        <li>
          Redirects are followed only while they stay on {domain.domain} itself: a home page that
          redirects to another host, www included, cannot be used.
        </li>
        <li>The server must be reachable from the public internet and reply within 5 seconds.</li>
      </ul>
      <RoutingRecords domain={domain} />
    </div>
  );
}
