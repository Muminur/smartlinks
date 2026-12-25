import React from 'react';
import { render, screen } from '@testing-library/react';
import { HttpFileGuide } from '@/components/domains/HttpFileGuide';
import type { Domain } from '@/lib/api/domains';

describe('HttpFileGuide', () => {
  it('shows the exact file location and content as plain text', () => {
    const { container } = render(
      <HttpFileGuide
        domain={
          {
            domain: 'links.example.com',
            verificationToken: 'tinyurl-verify=<img src=x>',
            dnsRecords: [],
          } as unknown as Domain
        }
      />
    );

    expect(
      screen.getByText('http://links.example.com/.well-known/domain-verification.txt')
    ).toBeInTheDocument();
    expect(screen.getByText('tinyurl-verify=<img src=x>')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy file content' })).toBeInTheDocument();
  });
});
