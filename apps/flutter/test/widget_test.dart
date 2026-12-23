import 'package:delta_flutter/core/utils/formatters.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('formatBirthDateInput inserts hyphens', () {
    expect(formatBirthDateInput('19980514'), '1998-05-14');
    expect(formatBirthDateInput('199805'), '1998-05');
    expect(formatBirthDateInput('1998'), '1998');
  });

  test('ageFromBirthDate validates calendar dates', () {
    expect(ageFromBirthDate('1998-02-31'), isNull);
    expect(ageFromBirthDate('not-a-date'), isNull);
    expect(ageFromBirthDate('1998-05-14'), isNotNull);
  });

  test('formatUsdCents formats currency', () {
    expect(formatUsdCents(499), r'$4.99');
    expect(formatUsdCents(1999), r'$19.99');
  });

  test('formatElapsed formats mm:ss', () {
    expect(formatElapsed(5), '0:05');
    expect(formatElapsed(72), '1:12');
  });
}
