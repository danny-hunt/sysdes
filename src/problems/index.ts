import type { ProblemSpec } from '../engine/types'
import { chatFanout } from './chat-fanout'
import { checkoutPayments } from './checkout-payments'
import { flashSale } from './flash-sale'
import { globalApi } from './global-api'
import { imageFeed } from './image-feed'
import { newsFeed } from './news-feed'
import { publicApi } from './public-api'
import { pushNotifications } from './push-notifications'
import { searchAutocomplete } from './search-autocomplete'
import { urlShortener } from './url-shortener'

export const builtinProblems: ProblemSpec[] = [
  urlShortener,
  flashSale,
  imageFeed,
  publicApi,
  searchAutocomplete,
  chatFanout,
  newsFeed,
  pushNotifications,
  checkoutPayments,
  globalApi,
]

export function problemById(id: string): ProblemSpec | undefined {
  return builtinProblems.find((p) => p.id === id)
}

export { parseProblem, problemSchema } from './schema'
