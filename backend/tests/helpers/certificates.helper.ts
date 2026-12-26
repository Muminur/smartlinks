import crypto, { KeyObject } from 'crypto';

/**
 * X.509 certificates for tests, made with Node's own crypto: a certificate authority
 * of the test's own and the certificates it issues, good and bad. Nothing here is
 * meant to be secure, only to be judged by a real TLS client the way real ones are.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const OID = {
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
};

/** One DER element: tag, length, content */
const der = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  const length =
    body.length < 0x80
      ? [body.length]
      : body.length < 0x100
        ? [0x81, body.length]
        : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};

const sequence = (...items: Buffer[]): Buffer => der(0x30, ...items);
const set = (...items: Buffer[]): Buffer => der(0x31, ...items);
const octets = (content: Buffer): Buffer => der(0x04, content);
const utf8 = (text: string): Buffer => der(0x0c, Buffer.from(text, 'utf8'));
const TRUE = der(0x01, Buffer.from([0xff]));

const integer = (bytes: Buffer): Buffer =>
  der(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);

const oid = (dotted: string): Buffer => {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const digits = [part & 0x7f];
    for (let value = part >>> 7; value > 0; value >>>= 7) {
      digits.unshift((value & 0x7f) | 0x80);
    }
    bytes.push(...digits);
  }
  return der(0x06, Buffer.from(bytes));
};

/** UTCTime up to 2049, GeneralizedTime after, as certificates require */
const time = (date: Date): Buffer => {
  const digits = date.toISOString().slice(0, 19).replace(/[-:T]/g, '');
  return date.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(`${digits.slice(2)}Z`))
    : der(0x18, Buffer.from(`${digits}Z`));
};

const distinguishedName = (commonName: string): Buffer =>
  sequence(
    set(sequence(oid(OID.organization), utf8('SmartLinks tests'))),
    set(sequence(oid(OID.commonName), utf8(commonName)))
  );

const extension = (id: string, critical: boolean, value: Buffer): Buffer =>
  sequence(oid(id), ...(critical ? [TRUE] : []), octets(value));

const toPem = (certificate: Buffer): string =>
  `-----BEGIN CERTIFICATE-----\n${certificate
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .trimEnd()}\n-----END CERTIFICATE-----\n`;

export interface TestCertificate {
  /** The certificate, PEM */
  pem: string;
  /** Its private key, PEM */
  keyPem: string;
  key: KeyObject;
  /** Its subject, as an issuer of other certificates names it */
  subject: Buffer;
}

export interface CertificateOptions {
  commonName: string;
  /** The DNS names of the certificate (subject alternative names); none by default */
  names?: string[];
  /** Who signs it; a certificate without an issuer signs itself */
  issuer?: TestCertificate;
  /** Whether it may sign other certificates */
  authority?: boolean;
  /** Days from now; negative for the past. From yesterday to a month from now by default. */
  validFromDays?: number;
  validToDays?: number;
}

export const createCertificate = ({
  commonName,
  names = [],
  issuer,
  authority = false,
  validFromDays = -1,
  validToDays = 30,
}: CertificateOptions): TestCertificate => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const subject = distinguishedName(commonName);
  const algorithm = sequence(oid(OID.ecdsaWithSha256));

  const serial = crypto.randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x01; // Positive, and without a leading zero byte

  const extensions = [
    extension(OID.basicConstraints, true, sequence(...(authority ? [TRUE] : []))),
    ...(names.length > 0
      ? [
          extension(
            OID.subjectAltName,
            false,
            // dNSName is choice [2] of GeneralName
            sequence(...names.map((name) => der(0x82, Buffer.from(name, 'ascii'))))
          ),
        ]
      : []),
  ];

  const body = sequence(
    der(0xa0, integer(Buffer.from([2]))), // Version 3
    integer(serial),
    algorithm,
    issuer?.subject ?? subject,
    sequence(
      time(new Date(Date.now() + validFromDays * DAY_MS)),
      time(new Date(Date.now() + validToDays * DAY_MS))
    ),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, sequence(...extensions))
  );
  const signature = crypto.sign('sha256', body, issuer?.key ?? privateKey);
  const certificate = sequence(body, algorithm, der(0x03, Buffer.from([0]), signature));

  return {
    pem: toPem(certificate),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    key: privateKey,
    subject,
  };
};
