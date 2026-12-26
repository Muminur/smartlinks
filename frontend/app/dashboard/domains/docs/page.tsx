'use client';

import Link from 'next/link';
import React from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronLeft,
  BookOpen,
  Globe,
  Shield,
  CheckCircle2,
  AlertCircle,
  Copy,
  ExternalLink,
  Zap,
  Code,
  Server,
  Lock,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { billingKeys, formatLimit, getPlans, TIER_ORDER } from '@/lib/api/billing';

export default function DomainDocsPage() {
  const router = useRouter();

  // How many custom domains each plan includes, as the server enforces it
  const { data: plans } = useQuery({
    queryKey: billingKeys.plans,
    queryFn: getPlans,
    staleTime: 1000 * 60 * 10,
  });
  const domainsByPlan = TIER_ORDER.flatMap((tier) => {
    const plan = plans?.find((candidate) => candidate.tier === tier);
    if (!plan) return [];
    const { customDomains } = plan.features;
    const amount = customDomains === 0 ? 'none' : formatLimit(customDomains).toLowerCase();
    return [`${plan.name}: ${amount}`];
  });

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success('Copied to clipboard');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-blue-600 via-indigo-600 to-purple-600 p-8 text-white shadow-2xl">
        <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0id2hpdGUiIHN0cm9rZS1vcGFjaXR5PSIwLjA1IiBzdHJva2Utd2lkdGg9IjEiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9InVybCgjZ3JpZCkiLz48L3N2Zz4=')] opacity-30" />

        <div className="relative space-y-4">
          <Button
            variant="ghost"
            onClick={() => router.push('/dashboard/domains')}
            className="gap-2 text-white hover:bg-white/20 hover:text-white -ml-2"
          >
            <ChevronLeft className="h-4 w-4" />
            Back to Domains
          </Button>

          <div>
            <h1 className="text-4xl font-bold tracking-tight flex items-center gap-3">
              <BookOpen className="h-10 w-10" />
              Domain Setup Documentation
            </h1>
            <p className="mt-2 text-lg text-white/90">
              Complete guide to setting up custom domains for your short links
            </p>
          </div>
        </div>
      </div>

      {/* Quick Start Guide */}
      <Card className="border-orange-500/20 bg-gradient-to-br from-orange-50 to-amber-50 dark:from-orange-950/20 dark:to-amber-950/20">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-orange-600" />
            Quick Start
          </CardTitle>
          <CardDescription>
            Follow these steps to get your custom domain up and running
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-4">
            <li className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-600 text-sm font-bold text-white">
                1
              </div>
              <div>
                <p className="font-semibold">Add your domain</p>
                <p className="text-sm text-muted-foreground">
                  Go to the Domains page and click &quot;Add Domain&quot; to register your custom domain
                </p>
              </div>
            </li>
            <li className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-600 text-sm font-bold text-white">
                2
              </div>
              <div>
                <p className="font-semibold">Configure DNS records</p>
                <p className="text-sm text-muted-foreground">
                  Add the provided DNS records to your domain registrar (see provider-specific guides below)
                </p>
              </div>
            </li>
            <li className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-600 text-sm font-bold text-white">
                3
              </div>
              <div>
                <p className="font-semibold">Wait for DNS propagation</p>
                <p className="text-sm text-muted-foreground">
                  DNS changes can take up to 48 hours to propagate globally (usually 5-30 minutes)
                </p>
              </div>
            </li>
            <li className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-600 text-sm font-bold text-white">
                4
              </div>
              <div>
                <p className="font-semibold">Verify your domain</p>
                <p className="text-sm text-muted-foreground">
                  Click &quot;Verify Domain&quot; to confirm DNS records are properly configured. A
                  domain that serves its own website can be verified with a file or a meta tag on
                  that site instead: choose the method when you add the domain. Until it is
                  verified a domain is not reserved, and another account can add the same name and
                  verify it first.
                </p>
              </div>
            </li>
            <li className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-green-600 text-sm font-bold text-white">
                ✓
              </div>
              <div>
                <p className="font-semibold">Create links on your domain</p>
                <p className="text-sm text-muted-foreground">
                  Choose the domain under &quot;Domain&quot; when you create a link. For HTTPS, see
                  &quot;SSL Certificates&quot; below.
                </p>
              </div>
            </li>
          </ol>
        </CardContent>
      </Card>

      {/* DNS Configuration by Provider */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Server className="h-5 w-5 text-orange-600" />
            DNS Configuration Guides
          </CardTitle>
          <CardDescription>
            Step-by-step instructions for popular domain registrars
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Accordion type="single" collapsible className="w-full">
            {/* Cloudflare */}
            <AccordionItem value="cloudflare">
              <AccordionTrigger>
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-orange-600" />
                  <span className="font-semibold">Cloudflare</span>
                  <Badge variant="outline" className="ml-2">
                    Recommended
                  </Badge>
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-4 pt-2">
                  <p className="text-sm text-muted-foreground">
                    Cloudflare offers free DNS with excellent performance and security features.
                  </p>
                  <ol className="space-y-3 text-sm">
                    <li>
                      1. Log in to your{' '}
                      <a
                        href="https://dash.cloudflare.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-orange-600 hover:underline inline-flex items-center gap-1"
                      >
                        Cloudflare Dashboard
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </li>
                    <li>2. Select your domain from the list</li>
                    <li>3. Click on the &quot;DNS&quot; tab in the navigation menu</li>
                    <li>4. Click &quot;Add record&quot; to add the following records:</li>
                  </ol>
                  <div className="rounded-lg bg-muted p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-sm">
                        <span className="text-orange-600">Type:</span> A
                        <br />
                        <span className="text-orange-600">Name:</span> @
                        <br />
                        <span className="text-orange-600">IPv4 address:</span> YOUR_IP_ADDRESS
                        <br />
                        <span className="text-orange-600">Proxy status:</span> DNS only (gray cloud)
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          copyToClipboard('Type: A\nName: @\nIPv4: YOUR_IP_ADDRESS')
                        }
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-950/20 p-3 flex gap-2">
                    <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                    <p className="text-sm text-amber-900 dark:text-amber-100">
                      Important: Make sure to disable Cloudflare proxy (set to DNS only) initially
                      for faster verification. You can enable it after verification is complete.
                    </p>
                  </div>
                </div>
              </AccordionContent>
            </AccordionItem>

            {/* GoDaddy */}
            <AccordionItem value="godaddy">
              <AccordionTrigger>
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-orange-600" />
                  <span className="font-semibold">GoDaddy</span>
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-4 pt-2">
                  <p className="text-sm text-muted-foreground">
                    GoDaddy is one of the largest domain registrars worldwide.
                  </p>
                  <ol className="space-y-3 text-sm">
                    <li>
                      1. Log in to your{' '}
                      <a
                        href="https://dcc.godaddy.com/domains"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-orange-600 hover:underline inline-flex items-center gap-1"
                      >
                        GoDaddy Domain Control Center
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </li>
                    <li>2. Click on your domain name to access the Domain Settings page</li>
                    <li>3. Scroll down and click &quot;Manage DNS&quot;</li>
                    <li>4. In the Records section, click &quot;Add&quot; to create a new record:</li>
                  </ol>
                  <div className="rounded-lg bg-muted p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-sm">
                        <span className="text-orange-600">Type:</span> A
                        <br />
                        <span className="text-orange-600">Host:</span> @
                        <br />
                        <span className="text-orange-600">Points to:</span> YOUR_IP_ADDRESS
                        <br />
                        <span className="text-orange-600">TTL:</span> 600 seconds (or default)
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          copyToClipboard('Type: A\nHost: @\nPoints to: YOUR_IP_ADDRESS\nTTL: 600')
                        }
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    5. Click &quot;Save&quot; to apply the changes
                  </p>
                </div>
              </AccordionContent>
            </AccordionItem>

            {/* Namecheap */}
            <AccordionItem value="namecheap">
              <AccordionTrigger>
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-orange-600" />
                  <span className="font-semibold">Namecheap</span>
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-4 pt-2">
                  <p className="text-sm text-muted-foreground">
                    Namecheap provides affordable domains with a user-friendly interface.
                  </p>
                  <ol className="space-y-3 text-sm">
                    <li>
                      1. Log in to your{' '}
                      <a
                        href="https://ap.www.namecheap.com/domains/list"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-orange-600 hover:underline inline-flex items-center gap-1"
                      >
                        Namecheap Account
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </li>
                    <li>2. Click &quot;Domain List&quot; in the left sidebar</li>
                    <li>3. Click the &quot;Manage&quot; button next to your domain</li>
                    <li>4. Navigate to the &quot;Advanced DNS&quot; tab</li>
                    <li>5. Click &quot;Add New Record&quot; and enter the following:</li>
                  </ol>
                  <div className="rounded-lg bg-muted p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-sm">
                        <span className="text-orange-600">Type:</span> A Record
                        <br />
                        <span className="text-orange-600">Host:</span> @
                        <br />
                        <span className="text-orange-600">Value:</span> YOUR_IP_ADDRESS
                        <br />
                        <span className="text-orange-600">TTL:</span> Automatic
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          copyToClipboard('Type: A Record\nHost: @\nValue: YOUR_IP_ADDRESS')
                        }
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    6. Click the green checkmark to save the record
                  </p>
                </div>
              </AccordionContent>
            </AccordionItem>

            {/* AWS Route 53 */}
            <AccordionItem value="route53">
              <AccordionTrigger>
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-orange-600" />
                  <span className="font-semibold">AWS Route 53</span>
                  <Badge variant="outline" className="ml-2">
                    Advanced
                  </Badge>
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-4 pt-2">
                  <p className="text-sm text-muted-foreground">
                    AWS Route 53 is a highly scalable DNS service for enterprise use.
                  </p>
                  <ol className="space-y-3 text-sm">
                    <li>
                      1. Log in to the{' '}
                      <a
                        href="https://console.aws.amazon.com/route53"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-orange-600 hover:underline inline-flex items-center gap-1"
                      >
                        AWS Management Console
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </li>
                    <li>2. Navigate to Route 53 service</li>
                    <li>3. Select &quot;Hosted zones&quot; from the left menu</li>
                    <li>4. Click on your domain&apos;s hosted zone</li>
                    <li>5. Click &quot;Create record&quot; and configure:</li>
                  </ol>
                  <div className="rounded-lg bg-muted p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-sm">
                        <span className="text-orange-600">Record name:</span> (leave empty for root)
                        <br />
                        <span className="text-orange-600">Record type:</span> A - IPv4 address
                        <br />
                        <span className="text-orange-600">Value:</span> YOUR_IP_ADDRESS
                        <br />
                        <span className="text-orange-600">TTL:</span> 300 seconds
                        <br />
                        <span className="text-orange-600">Routing policy:</span> Simple routing
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          copyToClipboard(
                            'Type: A\nName: (root)\nValue: YOUR_IP_ADDRESS\nTTL: 300'
                          )
                        }
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    6. Click &quot;Create records&quot; to apply the changes
                  </p>
                </div>
              </AccordionContent>
            </AccordionItem>

            {/* Google Domains */}
            <AccordionItem value="google-domains">
              <AccordionTrigger>
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-orange-600" />
                  <span className="font-semibold">Google Domains</span>
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-4 pt-2">
                  <div className="rounded-lg bg-blue-50 dark:bg-blue-950/20 p-3 flex gap-2">
                    <AlertCircle className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                    <p className="text-sm text-blue-900 dark:text-blue-100">
                      Note: Google Domains has been acquired by Squarespace. Existing domains
                      continue to work, but new registrations go through Squarespace.
                    </p>
                  </div>
                  <ol className="space-y-3 text-sm">
                    <li>1. Log in to Google Domains</li>
                    <li>2. Click on your domain name</li>
                    <li>3. Click on &quot;DNS&quot; in the left sidebar</li>
                    <li>4. Scroll down to &quot;Custom resource records&quot;</li>
                    <li>5. Add a new record with these values:</li>
                  </ol>
                  <div className="rounded-lg bg-muted p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-sm">
                        <span className="text-orange-600">Name:</span> @
                        <br />
                        <span className="text-orange-600">Type:</span> A
                        <br />
                        <span className="text-orange-600">TTL:</span> 1H
                        <br />
                        <span className="text-orange-600">Data:</span> YOUR_IP_ADDRESS
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          copyToClipboard('Name: @\nType: A\nTTL: 1H\nData: YOUR_IP_ADDRESS')
                        }
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">6. Click &quot;Add&quot; to save the record</p>
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </CardContent>
      </Card>

      {/* SSL Certificate Information */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Lock className="h-5 w-5 text-orange-600" />
            SSL Certificates
          </CardTitle>
          <CardDescription>HTTPS for your custom domains</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            A certificate for your domain is not issued automatically. This service answers every
            domain with one certificate, and your domain works over HTTPS once the operator of the
            service has added its name to that certificate. Until then, browsers show a certificate
            warning when someone opens a link on your domain. After your domain is verified, ask
            for it to be added through{' '}
            <Link href="/dashboard/support" className="text-orange-600 hover:underline">
              Support
            </Link>
            .
          </p>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-border p-4 space-y-2">
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-blue-600" />
                <h3 className="font-semibold">One certificate for the service</h3>
              </div>
              <p className="text-sm text-muted-foreground">
                The server presents the same certificate for every domain. A domain is secure
                only if its name is on that certificate.
              </p>
            </div>

            <div className="rounded-lg border border-border p-4 space-y-2">
              <div className="flex items-center gap-2">
                <Server className="h-5 w-5 text-orange-600" />
                <h3 className="font-semibold">Added by the operator</h3>
              </div>
              <p className="text-sm text-muted-foreground">
                The operator adds your domain and has the certificate issued again. Your DNS
                records must already point to the service, because each name is checked over
                HTTP (port 80) at that moment.
              </p>
            </div>

            <div className="rounded-lg border border-border p-4 space-y-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-green-600" />
                <h3 className="font-semibold">Renewed with the service</h3>
              </div>
              <p className="text-sm text-muted-foreground">
                Once your domain is on the certificate, it is renewed together with it on the
                server. You cannot upload a certificate of your own.
              </p>
            </div>

            <div className="rounded-lg border border-border p-4 space-y-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-5 w-5 text-orange-600" />
                <h3 className="font-semibold">Check it yourself</h3>
              </div>
              <p className="text-sm text-muted-foreground">
                No e-mail is sent about certificates. On the Domains page, choose &quot;Check
                certificate&quot; in the menu of the domain to see the certificate that answers
                for it and whether it lists your domain, or open one of its links in a browser.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Troubleshooting */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertCircle className="h-5 w-5 text-orange-600" />
            Troubleshooting
          </CardTitle>
          <CardDescription>Common issues and their solutions</CardDescription>
        </CardHeader>
        <CardContent>
          <Accordion type="single" collapsible className="w-full">
            <AccordionItem value="propagation">
              <AccordionTrigger>Domain verification failing</AccordionTrigger>
              <AccordionContent>
                <div className="space-y-3 pt-2 text-sm">
                  <p className="font-semibold">Possible causes and solutions:</p>
                  <ul className="list-disc list-inside space-y-2 ml-2">
                    <li>
                      <strong>DNS not propagated yet:</strong> Wait 5-30 minutes and try again.
                      Use{' '}
                      <a
                        href="https://dnschecker.org"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-orange-600 hover:underline"
                      >
                        dnschecker.org
                      </a>{' '}
                      to check propagation status
                    </li>
                    <li>
                      <strong>Incorrect DNS records:</strong> Double-check that your A record
                      points to the correct IP address
                    </li>
                    <li>
                      <strong>Cloudflare proxy enabled:</strong> Disable the orange cloud (proxy)
                      during initial verification
                    </li>
                    <li>
                      <strong>TTL too high:</strong> Lower your DNS record TTL to 300-600 seconds
                      for faster updates
                    </li>
                  </ul>
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="ssl-issues">
              <AccordionTrigger>Browser shows a certificate warning</AccordionTrigger>
              <AccordionContent>
                <div className="space-y-3 pt-2 text-sm">
                  <p className="font-semibold">Why HTTPS may not work on your domain:</p>
                  <ul className="list-disc list-inside space-y-2 ml-2">
                    <li>
                      <strong>Domain not on the certificate yet:</strong> The operator of the
                      service adds each custom domain by hand. Ask through{' '}
                      <Link href="/dashboard/support" className="text-orange-600 hover:underline">
                        Support
                      </Link>{' '}
                      once your domain is verified
                    </li>
                    <li>
                      <strong>DNS not pointing to the service:</strong> Your domain can only be
                      added while its DNS records point here and it can be reached over HTTP
                      (port 80)
                    </li>
                    <li>
                      <strong>CAA records blocking:</strong> If your domain has CAA records, they
                      must allow the certificate authority the service uses (Let&apos;s Encrypt in
                      the standard installation)
                    </li>
                    <li>
                      <strong>A proxy in front of your domain:</strong> If your DNS provider
                      proxies the traffic, visitors see the proxy&apos;s certificate and its
                      settings decide how it connects to the service
                    </li>
                  </ul>
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="redirects">
              <AccordionTrigger>Short links not redirecting</AccordionTrigger>
              <AccordionContent>
                <div className="space-y-3 pt-2 text-sm">
                  <p className="font-semibold">Troubleshooting redirect issues:</p>
                  <ul className="list-disc list-inside space-y-2 ml-2">
                    <li>
                      <strong>Link created on another domain:</strong> A custom domain serves only
                      the links that were created on it. Choose your domain under &quot;Domain&quot;
                      in the Create Link dialog
                    </li>
                    <li>
                      <strong>Link created before domain setup:</strong> The domain of a link
                      cannot be changed afterwards. Create the link again on your domain
                    </li>
                    <li>
                      <strong>Domain not verified or not active:</strong> Only a verified, active
                      domain can be chosen for new links
                    </li>
                    <li>
                      <strong>Browser caching:</strong> Clear your browser cache or try in
                      incognito mode
                    </li>
                    <li>
                      <strong>DNS still pointing elsewhere:</strong> Verify DNS records are
                      correct using dig or nslookup
                    </li>
                  </ul>
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="performance">
              <AccordionTrigger>Slow redirect performance</AccordionTrigger>
              <AccordionContent>
                <div className="space-y-3 pt-2 text-sm">
                  <p className="font-semibold">Improving redirect speed:</p>
                  <ul className="list-disc list-inside space-y-2 ml-2">
                    <li>
                      <strong>Enable Cloudflare:</strong> Use Cloudflare&apos;s CDN for faster global
                      redirects (after verification)
                    </li>
                    <li>
                      <strong>Lower TTL initially:</strong> During testing, use low TTL values
                      (300s) for faster updates
                    </li>
                    <li>
                      <strong>Check server location:</strong> If your audience is global, consider
                      using a CDN
                    </li>
                    <li>
                      <strong>Optimize analytics:</strong> Heavy analytics can slow redirects;
                      balance tracking needs with speed
                    </li>
                  </ul>
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </CardContent>
      </Card>

      {/* FAQ */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Code className="h-5 w-5 text-orange-600" />
            Frequently Asked Questions
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Accordion type="single" collapsible className="w-full">
            <AccordionItem value="faq-1">
              <AccordionTrigger>Can I use a subdomain instead of root domain?</AccordionTrigger>
              <AccordionContent>
                <p className="text-sm pt-2">
                  Yes! You can use subdomains like <code>go.yourdomain.com</code> or{' '}
                  <code>links.yourdomain.com</code>. Simply add the subdomain name in the &quot;Host&quot;
                  field when creating DNS records (e.g., &quot;go&quot; instead of &quot;@&quot;).
                </p>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="faq-2">
              <AccordionTrigger>How long does DNS propagation take?</AccordionTrigger>
              <AccordionContent>
                <p className="text-sm pt-2">
                  Typically 5-30 minutes, but can take up to 48 hours for global propagation.
                  Most users see changes within 15 minutes. Use tools like dnschecker.org to
                  monitor propagation status across different regions.
                </p>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="faq-3">
              <AccordionTrigger>Do I need to configure SSL manually?</AccordionTrigger>
              <AccordionContent>
                <p className="text-sm pt-2">
                  You cannot install a certificate yourself, and none is issued automatically.
                  The operator of the service adds your verified domain to the certificate of the
                  service; ask for it through{' '}
                  <Link href="/dashboard/support" className="text-orange-600 hover:underline">
                    Support
                  </Link>
                  . From then on the certificate is renewed on the server with your domain on it.
                </p>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="faq-4">
              <AccordionTrigger>Can I use multiple custom domains?</AccordionTrigger>
              <AccordionContent>
                <p className="text-sm pt-2">
                  That depends on your plan
                  {domainsByPlan.length > 0 && ` (${domainsByPlan.join(', ')})`}. The{' '}
                  <Link href="/dashboard/subscription" className="text-orange-600 hover:underline">
                    Subscription page
                  </Link>{' '}
                  shows how many you have used.
                </p>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="faq-5">
              <AccordionTrigger>What happens if my domain expires?</AccordionTrigger>
              <AccordionContent>
                <p className="text-sm pt-2">
                  If your domain registration expires, all short links using that domain will stop
                  working. This service does not watch your registration and sends no reminders, so
                  switch on automatic renewal at your registrar and keep your payment details there
                  up to date.
                </p>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="faq-6">
              <AccordionTrigger>Can I transfer my domain to another user?</AccordionTrigger>
              <AccordionContent>
                <div className="space-y-2 pt-2 text-sm">
                  <p>
                    Yes. On the Domains page, choose &quot;Transfer to another account&quot; in the
                    menu of a verified domain and enter the email address of the receiving account.
                    If that address has an account with a verified email address, it sees the offer
                    on its own Domains page and can accept or decline it within 7 days. You can
                    cancel the offer until then.
                  </p>
                  <p>
                    When the offer is accepted, the domain and the links you created on it move to
                    the other account. The new owner needs a plan with room for another custom
                    domain and for the active links on that domain.
                  </p>
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </CardContent>
      </Card>

      {/* Need Help Card */}
      <Card className="border-blue-500/20 bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20">
        <CardContent className="pt-6">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white">
              <BookOpen className="h-6 w-6" />
            </div>
            <div className="flex-1">
              <h3 className="font-semibold text-lg">Need Additional Help?</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                If you&apos;re experiencing issues not covered in this guide, our support team is here
                to help. Contact us at{' '}
                <a href="mailto:support@shortlinks.com" className="text-orange-600 hover:underline">
                  support@shortlinks.com
                </a>
                .
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
