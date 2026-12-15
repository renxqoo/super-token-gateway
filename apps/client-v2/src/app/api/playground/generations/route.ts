import { handleHistory } from './handle-history';

export async function GET(request: Request) {
  return handleHistory(request);
}
