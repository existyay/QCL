import type { QclApi } from '../../shared/api';

declare global {
  interface Window {
    qcl: QclApi;
  }
}

export {};
