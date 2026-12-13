import { describe, expect, it } from 'vitest';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { COLLECTION_COLORS, collectionColor } from '@shared/models/api/collectionColor';

describe('a collection colour', () => {
    it('is derived from the id when none was picked, and stays the same', () => {
        const collection = new ApiCollection('Dogs', '', 'col-123');
        expect(COLLECTION_COLORS).toContain(collectionColor(collection));
        expect(collectionColor(new ApiCollection('Renamed', '', 'col-123'))).toBe(collectionColor(collection));
    });

    it('is the picked one when set, and survives a save and load', () => {
        const collection = new ApiCollection('Dogs', '', 'col-123');
        collection.Color = '#123abc';
        const loaded = ApiCollection.fromJSON(collection.toJSONString());
        expect(loaded.Color).toBe('#123abc');
        expect(collectionColor(loaded)).toBe('#123abc');
    });

    it('is not written when none was picked', () => {
        expect(new ApiCollection('Dogs', '').toJSON()).not.toHaveProperty('Color');
    });

    it.each(['red', '#fff', '#12345g', 'url(x)', '#123456; background: url(x)', 42])('ignores %s from a file', color => {
        const json = JSON.stringify({ ...new ApiCollection('Dogs', '', 'col-1').toJSON(), Color: color });
        expect(ApiCollection.fromJSON(json).Color).toBeUndefined();
    });
});
