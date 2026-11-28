import 'dotenv/config';
import nacl from 'tweetnacl';
import bs58 from 'bs58';

const expected: Record<string, string> = {
  KEYCHAIN_INVOICE_CREATOR_KEY: 'HU8MGyo1TD8BXZMSzcUs2k17rASVg7TfsgA5us59Ms3c',
  KEYCHAIN_CRANKER_KEY: 'ErJaScV76Nrrn3vCV3zbtpCRoFDQmXzccgWCXJVGfm3g',
  KEYCHAIN_OFFRAMP_OPERATOR_KEY: 'TTCh4FWpBsTU24BccFQN6aJoGrFAVjCgpZLo1Tjf9vi',
};

for (const [name, pub] of Object.entries(expected)) {
  const v = process.env[name];
  if (!v) { console.log(name, '-> MISSING'); continue; }
  try {
    const raw = bs58.decode(v);
    const kp = raw.length === 64 ? nacl.sign.keyPair.fromSecretKey(raw) : nacl.sign.keyPair.fromSeed(raw);
    console.log(name, bs58.encode(kp.publicKey) === pub ? '-> OK, matches the expected wallet' : '-> WRONG: this key belongs to a different wallet');
  } catch {
    console.log(name, '-> not a valid base58 key');
  }
}
