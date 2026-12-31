export type AdFilterLocation = {
  peerId: PeerId,
  mid: number,
  groupedId?: string,
  albumMids?: number[]
};

export type AdFilterMark = AdFilterLocation & {
  // Older versions only stored the location.
  accountId?: PeerId,
  fingerprint?: string,
  // Locations for review only. An edited copy must still match by content to be hidden.
  copies?: AdFilterLocation[]
};

export type AdFilterSettings = {
  enabled: boolean,
  markedMessages: AdFilterMark[]
};

export const AD_FILTER_SETTINGS_INIT: AdFilterSettings = {
  enabled: true,
  markedMessages: []
};
