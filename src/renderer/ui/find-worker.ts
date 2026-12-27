import { findMatches, type SearchInput } from '../../shared/find';
self.onmessage = (event: MessageEvent<SearchInput>) => self.postMessage(findMatches(event.data));
