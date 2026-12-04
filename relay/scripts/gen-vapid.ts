// Prints a fresh VAPID key pair for web push. Put the three lines in the server settings file; keep the private key secret.
import { generateVAPIDKeys } from 'web-push';
const k = generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}\nVAPID_SUBJECT=mailto:you@your-domain.example`);
