import { handleFetch } from './app.js';

export default {
  async fetch(request, env) {
    return handleFetch(request, env);
  },
};
