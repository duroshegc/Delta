import 'package:flutter/foundation.dart';
import 'package:geocoding/geocoding.dart';
import 'package:geolocator/geolocator.dart';

class MemberPlace {
  const MemberPlace({required this.latitude, required this.longitude, this.city, this.country});

  final double latitude;
  final double longitude;
  final String? city;

  /// ISO 3166-1 alpha-2 code.
  final String? country;
}

enum LocationProblem {
  denied('Delta needs your location to show people near you.'),
  blocked('Location is turned off for Delta. You can allow it in Settings.'),
  unavailable("We couldn't find your location. Check that location is on and try again.");

  const LocationProblem(this.message);
  final String message;
}

class LocationException implements Exception {
  const LocationException(this.problem);
  final LocationProblem problem;
}

Future<Position?> _lastPosition() async {
  try {
    final last = await Geolocator.getLastKnownPosition(forceAndroidLocationManager: true);
    final fresh = last != null && DateTime.now().difference(last.timestamp).inHours < 24;
    return fresh ? last : null;
  } catch (_) {
    return null;
  }
}

Future<Position> _readPosition({required bool quietly}) async {
  if (defaultTargetPlatform == TargetPlatform.android && !kIsWeb) {
    // Google's location service can put a long "Location Accuracy" dialog in
    // front of the member. Android's own service never does, and is accurate
    // enough for a rough position.
    try {
      return await Geolocator.getCurrentPosition(
        locationSettings: AndroidSettings(
          accuracy: LocationAccuracy.low,
          forceLocationManager: true,
          timeLimit: const Duration(seconds: 10),
        ),
      );
    } catch (_) {
      // For example Wi-Fi and cell positioning are off.
      final last = await _lastPosition();
      if (last != null) return last;
      if (quietly) rethrow;
    }
  }
  return Geolocator.getCurrentPosition(
    locationSettings: const LocationSettings(
      accuracy: LocationAccuracy.low,
      timeLimit: Duration(seconds: 15),
    ),
  );
}

/// Finds roughly where the member is, asking for permission when needed.
/// With [quietly], fails rather than showing any system dialog.
Future<MemberPlace> findMyPlace({bool quietly = false}) async {
  var permission = await Geolocator.checkPermission();
  if (permission == LocationPermission.denied && !quietly) {
    permission = await Geolocator.requestPermission();
  }
  if (permission == LocationPermission.deniedForever) {
    throw const LocationException(LocationProblem.blocked);
  }
  if (permission == LocationPermission.denied) {
    throw const LocationException(LocationProblem.denied);
  }

  final Position position;
  try {
    position = await _readPosition(quietly: quietly);
  } catch (_) {
    throw const LocationException(LocationProblem.unavailable);
  }

  // About one kilometre: enough for "people near you", without ever sending
  // anyone's home address to the server.
  final latitude = double.parse(position.latitude.toStringAsFixed(2));
  final longitude = double.parse(position.longitude.toStringAsFixed(2));

  Placemark? place;
  try {
    final places = await Geocoding()
        .placemarkFromCoordinates(latitude, longitude)
        .timeout(const Duration(seconds: 5));
    place = places.firstOrNull;
  } catch (_) {
    // The city name is a nicety; distance works without it.
  }
  String? text(String? value) => (value?.trim().isEmpty ?? true) ? null : value!.trim();
  return MemberPlace(
    latitude: latitude,
    longitude: longitude,
    city: text(place?.locality) ?? text(place?.administrativeArea),
    country: text(place?.isoCountryCode)?.toUpperCase(),
  );
}
