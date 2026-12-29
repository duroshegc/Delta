import 'package:delta_flutter/core/location.dart';
import 'package:delta_flutter/features/profile/profile_api.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const home = MemberPlace(latitude: 48.86, longitude: 2.35, country: 'FR');

Profile profileAt(MemberPlace place) => Profile(
  userId: 'me',
  displayName: 'Ada',
  birthDate: '1998-05-14',
  latitude: place.latitude,
  longitude: place.longitude,
  country: place.country,
);

class _Profile extends ProfileNotifier {
  @override
  ProfileState build() => ProfileState(profile: profileAt(home));
}

class _Api implements ProfileApi {
  final writes = <MemberPlace>[];

  @override
  Future<Profile?> updatePlace(MemberPlace place) async {
    writes.add(place);
    return profileAt(place);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  test('quiet travel refresh detects small moves and live searches renew the same fix', () async {
    final api = _Api();
    final quiet = <bool>[];
    const moved = MemberPlace(latitude: 48.87, longitude: 2.35, country: 'FR');
    final container = ProviderContainer(
      overrides: [
        profileProvider.overrideWith(_Profile.new),
        profileApiProvider.overrideWithValue(api),
        devicePlaceProvider.overrideWithValue(({bool quietly = false}) async {
          quiet.add(quietly);
          return moved;
        }),
      ],
    );
    addTearDown(container.dispose);
    final notifier = container.read(profileProvider.notifier);
    expect(await notifier.refreshLocation(), isTrue);
    expect(await notifier.refreshLocation(), isFalse);
    await notifier.shareLocation(requireCountry: true);
    expect(api.writes, [moved, moved]);
    expect(quiet, [true, true, false]);
  });

  test('denied permission never resubmits a stored location', () async {
    final api = _Api();
    final container = ProviderContainer(
      overrides: [
        profileProvider.overrideWith(_Profile.new),
        profileApiProvider.overrideWithValue(api),
        devicePlaceProvider.overrideWithValue(({bool quietly = false}) async {
          throw const LocationException(LocationProblem.denied);
        }),
      ],
    );
    addTearDown(container.dispose);
    final notifier = container.read(profileProvider.notifier);
    await expectLater(notifier.shareLocation(), throwsA(isA<LocationException>()));
    expect(api.writes, isEmpty);
  });
}
