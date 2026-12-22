import { toNextJsHandler } from 'better-auth/next-js';
import { auth } from '../../../../lib/account-auth';

const handlers = auth ? toNextJsHandler(auth) : null;
const unavailable = () => new Response('Account sign-in is not configured', { status: 503 });

export const GET = handlers?.GET ?? unavailable;
export const POST = handlers?.POST ?? unavailable;
